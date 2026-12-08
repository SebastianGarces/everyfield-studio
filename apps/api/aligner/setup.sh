#!/usr/bin/env bash
# Installs the caption aligner for this user only: a Python virtualenv and the wav2vec2 model, both under
# STUDIO_ALIGNER_HOME (default ~/.cache/everyfield-studio/aligner). No sudo, no system packages, nothing global.
# Needs uv (https://docs.astral.sh/uv/) on PATH; uv provides the Python. Safe to run again: it reuses what is there.
set -euo pipefail
HOME_DIR="${STUDIO_ALIGNER_HOME:-$HOME/.cache/everyfield-studio/aligner}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME_DIR"
# Same rule as bunfig.toml's minimumReleaseAge: nothing published in the last 7 days.
CUTOFF="$(date -u -v-7d +%Y-%m-%dT00:00:00Z 2>/dev/null || date -u -d '7 days ago' +%Y-%m-%dT00:00:00Z)"
# uv is required: plain pip can't hold transitive packages to the 7-day rule, so it would bypass it.
if ! command -v uv >/dev/null; then
  echo "The caption aligner needs uv (brew install uv, or https://docs.astral.sh/uv/). Captions use whisper's times until then." >&2
  exit 1
fi
[ -x "$HOME_DIR/venv/bin/python" ] || uv venv --python 3.12 "$HOME_DIR/venv"
uv pip install --python "$HOME_DIR/venv/bin/python" --exclude-newer "$CUTOFF" -r "$HERE/requirements.txt"
echo "Downloading the model (facebook/wav2vec2-base-960h, about 360 MB) into $HOME_DIR/hf ..."
HF_HOME="$HOME_DIR/hf" "$HOME_DIR/venv/bin/python" -c "
from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor
Wav2Vec2Processor.from_pretrained('facebook/wav2vec2-base-960h'); Wav2Vec2ForCTC.from_pretrained('facebook/wav2vec2-base-960h')"
echo "Caption aligner ready in $HOME_DIR"
