"""Export the pinned upstream CRMArena-Pro ReAct prompts to agent/prompts/baseline/*.md.

The files keep Python str.format placeholders ({system}, {system_description}, {{ }}), so the TypeScript
renderer applies exactly what upstream ChatAgent applies. Values are read from the imported module, because
prompts.py defines SYSTEM_METADATA twice.

    python export_prompts.py           # write the files
    python export_prompts.py --check   # exit 1 if a file differs from upstream
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parents[1] / "prompts" / "baseline"
sys.path.insert(0, str(ROOT / "data" / "external" / "CRMArena"))

from crm_sandbox.agents import prompts as P  # noqa: E402

FILES = {
    "react-internal.md": P.REACT_INTERNAL_PROMPT,
    "react-external.md": P.REACT_EXTERNAL_PROMPT,
    "react-external-privacy.md": P.REACT_PRIVACY_AWARE_EXTERNAL_PROMPT,
    "react-internal-interactive.md": P.REACT_INTERNAL_INTERACTIVE_PROMPT,
    "react-external-interactive.md": P.REACT_EXTERNAL_INTERACTIVE_PROMPT,
    "react-external-privacy-interactive.md": P.REACT_PRIVACY_AWARE_EXTERNAL_INTERACTIVE_PROMPT,
    "schema.md": P.SCHEMA_STRING,
    "task-metadata.md": P.SYSTEM_METADATA,
    "invalid-action.md": P.REACT_RULE_STRING,
}


def main() -> int:
    check = "--check" in sys.argv
    stale = []
    for name, text in FILES.items():
        path = OUT / name
        if check:
            if not path.exists() or path.read_text("utf-8") != text:
                stale.append(name)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, "utf-8", newline="")
    if stale:
        print("prompts differ from upstream: " + ", ".join(stale) + " (run export_prompts.py)", file=sys.stderr)
        return 1
    print(("checked " if check else "wrote ") + f"{len(FILES)} prompts in {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
