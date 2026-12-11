#!/bin/zsh
# Sets up the tools that make a song's backing without the guitar and align it with the tab:
#   ~/Library/Application Support/riffstreak-separator/venv        audio-separator (BS-RoFormer SW)
#   ~/Library/Application Support/riffstreak-separator/align-venv  synctoolbox (MrMsDTW)
# Two envs because synctoolbox pins older numpy/numba/librosa than audio-separator wants.
set -euo pipefail
command -v uv >/dev/null || brew install uv
command -v ffmpeg >/dev/null || brew install ffmpeg
ROOT="$HOME/Library/Application Support/riffstreak-separator"
mkdir -p "$ROOT/models"
cd "$ROOT"
[ -d venv ] || uv venv --python 3.12 venv
VIRTUAL_ENV="$ROOT/venv" uv pip install "audio-separator[cpu]" audioread
[ -d align-venv ] || uv venv --python 3.12 align-venv
VIRTUAL_ENV="$ROOT/align-venv" uv pip install synctoolbox soundfile
echo "Ready: $ROOT"
