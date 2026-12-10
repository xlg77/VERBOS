# VERBOS

VERBOS is a verb-driven programming language studio.

## GitHub Pages

This repository deploys the root directory to GitHub Pages with GitHub Actions.

## Laya integration

VERBOS uses a real Laya English decision model in the browser through ONNX Runtime Web. No Python server or local API server is required. The model is hosted on Hugging Face and is downloaded on first use (several hundred MB); browser Cache Storage is used for later visits. Inference runs locally in the browser.

The browser bridge is an integration adapter. The model implementation is an unofficial browser port derived from the Apache-2.0 Laya project and its browser port. See https://github.com/vishalmysore/layaForWeb and https://github.com/NandhaKishorM/laya.

The model is an English checkpoint. VERBOS source code can remain Korean/English, but Laya's understanding quality is strongest for English input.

## First use

Open the site, click Laya 연결 확인 (or run a decide statement), and wait for the model download and initialization. The initial download is large; later visits can reuse cached model parts.
