"""Harbor agent adapter: Pi 1.8.0 with the Copperline router plugin.

Subclasses Harbor 0.28.0's built-in Pi adapter (harbor.agents.installed.pi.Pi) and keeps its install,
session capture and trajectory conversion. It adds: our extension, policy and models.json uploaded into
the task container; the provider keys passed as environment variables (never written to a file); and
the router's trace directory under /logs/agent/route so Harbor copies it into the trial folder.

Configurations (see README):
  A    --model google/gemini-4-hydrogen                --ak router_mode=observe
  B    --model nvidia/nvidia/nemotron-3-ultra-550b-a55b --ak router_mode=observe
  Best --model router/auto                              --ak router_mode=route --ak router_engine=rules
"""

from __future__ import annotations

import json
import os
import shlex
import uuid
from pathlib import Path, PurePosixPath
from typing import override

import yaml
from pydantic import Field

from harbor.agents.installed.base import with_prompt_template
from harbor.agents.installed.pi import Pi, PiOptions, _PI_LOG_FILTER
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO = Path(__file__).resolve().parent.parent
REMOTE = PurePosixPath("/tmp/harbor-pi-agent")
REMOTE_PLUGIN = REMOTE / "router"
KEY_NAMES = ["GEMINI_API_KEY", "GEMINI_API_KEY_2", "NVIDIA_API_KEY", "OPENROUTER_API_KEY"]


class RoutedPiOptions(PiOptions):
    router_mode: str = Field(default="route", description="route = router/auto decides; observe = pinned model, usage logged")
    router_engine: str = Field(default="rules", description="Decision engine: rules | score")
    router_off: bool = Field(default=False, description="Kill switch: policy routing off, pinned model only")


class RoutedPi(Pi):
    options_model = RoutedPiOptions
    options: RoutedPiOptions
    MODEL_CONNECTION = None  # our models.json carries the providers; keys come from the host environment

    @staticmethod
    @override
    def name() -> str:
        return "pi"

    @classmethod
    @override
    def check_model_credentials(cls, connection, *, kwargs, env, explicit_env=None):
        missing = [k for k in ("NVIDIA_API_KEY",) if not os.environ.get(k)]
        if missing:
            raise RuntimeError(f"Missing keys in the host environment: {missing}")

    async def _upload(self, environment: BaseEnvironment, local: Path, remote: PurePosixPath) -> None:
        await self._upload_config_text(environment, content=local.read_text(), remote_path=remote.as_posix(), filename=local.name)

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        if not self.model_name:
            raise ValueError("--model is required: provider/model or router/auto")
        provider, model_id = self.model_name.split("/", 1)

        # 1. Upload the plugin, the policy and the provider config.
        await self.exec_as_agent(environment, command=f"mkdir -p {REMOTE_PLUGIN}/src {REMOTE_PLUGIN}/policy && chmod 700 {REMOTE}")
        for f in ("core.ts", "index.ts"):
            await self._upload(environment, REPO / "plugin" / "src" / f, REMOTE_PLUGIN / "src" / f)
        policy_json = json.dumps(yaml.safe_load((REPO / "policy" / "route-policy.yaml").read_text()), indent=1)
        await self._upload_config_text(environment, content=policy_json, remote_path=(REMOTE_PLUGIN / "policy" / "route-policy.json").as_posix(), filename="route-policy.json")
        await self._upload(environment, REPO / "config" / "models.json", REMOTE / "models.json")
        # Same retry budget for every configuration: NVIDIA's free endpoints drop connections, and Pi's
        # default of 3 retries ended two pinned runs early. Changes nothing for a run without errors.
        await self._upload(environment, REPO / "config" / "settings.json", REMOTE / "settings.json")

        extension_paths = [(REMOTE_PLUGIN / "src" / "index.ts").as_posix()]
        if self.options.max_turns is not None:
            extension_paths.append(await self._write_max_turns_extension(environment, self.options.max_turns))
        extension_args = "".join(f"--extension {shlex.quote(p)} " for p in extension_paths)

        trial = self.logs_dir.parent.name  # e.g. copier-org__copier-2646__AbC123
        trace_dir = self.environment_logs_dir / "route"
        env: dict[str, str] = {k: v for k in KEY_NAMES if (v := os.environ.get(k))}
        env.update({
            "PI_CODING_AGENT_DIR": REMOTE.as_posix(),
            "ROUTER_POLICY": (REMOTE_PLUGIN / "policy" / "route-policy.json").as_posix(),
            "ROUTER_TRACE_DIR": str(trace_dir),
            "ROUTER_TASK_ID": trial,
            "ROUTER_MODE": self.options.router_mode,
            "ROUTER_ENGINE": self.options.router_engine,
            "PI_VERSION": self._version or "",
        })
        if self.options.router_off:
            env["ROUTER_OFF"] = "1"

        cli_flags = self.build_cli_flags()
        cli_flags = cli_flags + " " if cli_flags else ""
        session_dir = self.environment_logs_dir / self._SESSIONS_DIRECTORY
        output_path = self.environment_logs_dir / self._OUTPUT_FILENAME
        var = f"pi_instruction_{uuid.uuid4().hex}"
        env[var.upper()] = instruction
        log_path = shlex.quote(str(output_path))
        await self.exec_as_agent(
            environment,
            command=(
                f'{var}="${var.upper()}"; unset {var.upper()}; '
                f". ~/.nvm/nvm.sh; mkdir -p {shlex.quote(str(session_dir))} {shlex.quote(str(trace_dir))} && "
                "{ status=$(exec 3>&1; { "
                f'printf "%s" "${var}" | '
                f"pi --print --mode json --session-dir {shlex.quote(str(session_dir))} "
                f"--provider {shlex.quote(provider)} --model {shlex.quote(model_id)} "
                f"{extension_args}{cli_flags}"
                '3>&- 2>&1; echo "$?" >&3; } | '
                f"node -e {shlex.quote(_PI_LOG_FILTER)} 3>&- > {log_path}"
                ") || status=$?; "
                f'if [ "$status" != 0 ]; then tail -c 8192 {log_path} >&2; exit "${{status:-1}}"; fi; }}'
            ),
            env=env,
        )
