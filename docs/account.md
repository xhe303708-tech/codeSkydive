# Accounts and model configuration

codeSkydive is local-first and does not require a hosted account. The model provider is configured on the local
machine, either through **Settings → Model** in the desktop app or through a provider entry in the service
configuration.

Supported provider entries use an OpenAI-compatible endpoint or one of the documented relay formats. Local runtimes
such as Ollama, LM Studio, llama.cpp and vLLM work through the same provider entry. API keys stay on the local machine.

This repository no longer ships a hosted-plan, credits or remote-account service. Older builds that navigated to an
account or pricing page should be updated to the current local provider settings described in
[`models.md`](models.md) and [`relay-providers.md`](relay-providers.md).
