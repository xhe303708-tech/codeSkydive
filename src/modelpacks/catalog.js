// Official local model-pack catalog (docs/windows-overhaul-local-first.md v2, section 5).
//
// Only two packs are listed:
//   1. `local-maiui-2b` — the MAI-UI-2B GGUF vision/UI model (community Q4_K_M quantization of the
//      Apache-2.0 upstream model, plus its mmproj projector and Jinja chat template). Every archive
//      is pinned by size and SHA-256; the same checksum is checked whichever mirror served it.
//   2. `runtime-llama` — the shared llama.cpp `llama-server` runtime archive that serves the model
//      over an OpenAI-compatible loopback endpoint.
//
// Dexter-1, UI-TARS-7B, Qwen2.5-VL-3B and GUI-Actor-3B are deliberately NOT listed: the Qwen/VL
// weights carry a non-commercial qwen-research license, and the others are outside this release.
//
// No network call happens here: this module only describes pinned URLs, sizes and checksums.

const HF = "https://huggingface.co";
const HF_MIRROR = "https://hf-mirror.com";
const MODEL_REPO = "mradermacher/MAI-UI-2B-GGUF"; // community quant of upstream Tongyi-MAI/MAI-UI-2B
const TEMPLATE_REPO = "Tongyi-MAI/MAI-UI-2B";

// GitHub release assets are intermittently reset from some networks (direct github.com timed out on
// this host tonight; the proxies delivered ~1 MB in ~2.3 s). The two mirrors carry the same archives,
// ordered proxy-first for the auto/china mirror modes; the origin stays last.
export const GH_MIRRORS = ["https://ghproxy.net/", "https://gh-proxy.com/"];

/** Origin GitHub release asset URL. */
export function githubReleaseUrl(repo, asset) {
  return `https://github.com/${repo}/releases/download/${asset}`;
}

/** Proxy-first mirror list for a GitHub release asset: ghproxy.net, gh-proxy.com, origin. */
export function githubMirrorUrls(repo, asset) {
  const origin = githubReleaseUrl(repo, asset);
  return [`${GH_MIRRORS[0]}${origin}`, `${GH_MIRRORS[1]}${origin}`, origin];
}

const ggufUrl = (file) => [
  `${HF_MIRROR}/${MODEL_REPO}/resolve/main/${file}`,
  `${HF}/${MODEL_REPO}/resolve/main/${file}`,
];

// The Jinja template lives in the upstream repo; ModelScope mirrors the template (it does NOT mirror
// the GGUF weights — those 404 there, so they are never listed above).
const templateUrls = [
  `https://modelscope.cn/models/${TEMPLATE_REPO}/resolve/master/chat_template.jinja`,
  `${HF_MIRROR}/${TEMPLATE_REPO}/resolve/main/chat_template.jinja`,
  `${HF}/${TEMPLATE_REPO}/raw/main/chat_template.jinja`,
];

/**
 * The MAI-UI-2B pack. `files` are downloaded in order; each entry pins `size` and `sha256` (hex).
 * The template entry additionally carries a small structural validation (`mustContain`, KB bounds)
 * run after the SHA check passes.
 */
export const MAIUI_PACK = {
  id: "local-maiui-2b",
  name: "MAI-UI-2B Local Brain",
  badge: "Recommended",
  badges: ["Recommended", "中/EN", "Lightweight 2B"],
  languages: ["zh", "en"],
  // Good at offline text/element grounding and checks; fine-grained icon pointing is helped by the
  // local zoom-in ladder plus UIA/OCR snap. No ScreenSpot headline number is claimed here.
  detail: "Runs offline on this PC for local element grounding, on-screen checks and the local "
    + "planner. Mixed Chinese/English; lightweight 2B, about 2.5–3.5 GB VRAM. Tiny icons are located "
    + "with the local zoom-in ladder and a UIA/OCR snap.",
  vramEstimateMiB: 3200,
  license: "Apache-2.0 (upstream); GGUF quantization by mradermacher (community)",
  licenseUrl: "https://huggingface.co/Tongyi-MAI/MAI-UI-2B",
  upstreamUrl: "https://huggingface.co/Tongyi-MAI/MAI-UI-2B",
  paperUrl: "https://arxiv.org/abs/2512.22047",
  enabledFor: ["grounding", "monitor", "local-plan"],
  files: [
    {
      name: "model.gguf",
      source: "MAI-UI-2B.Q4_K_M.gguf",
      size: 1107410400,
      sha256: "b94cb3016fba2a47ea8de73e2dd647e47547d9367bf40c45118350ad50554784",
      urls: ggufUrl("MAI-UI-2B.Q4_K_M.gguf"),
    },
    {
      name: "mmproj.gguf",
      source: "MAI-UI-2B.mmproj-Q8_0.gguf",
      size: 445053216,
      sha256: "abeaacca571eeaf59ff193d3485025d0e532cd9c04501ef6779a685182fe561e",
      urls: ggufUrl("MAI-UI-2B.mmproj-Q8_0.gguf"),
    },
    {
      name: "chat_template.jinja",
      source: "chat_template.jinja",
      size: 5292,
      sha256: null, // the template text is validated structurally; no pinned SHA for the mirror copy
      urls: templateUrls,
      validate: { minKb: 3, maxKb: 20, mustContain: ["<tool_call>", "<|im_end|>"] },
    },
  ],
};

/**
 * Shared llama.cpp runtime. The newest tag matching `/^b\d+$/` is resolved against the GitHub
 * releases API at install time (never `/releases/latest`); the resolved metadata is cached for 24 h.
 * Assets: CUDA 13.5 archive + CUDA runtime archive, Vulkan fallback, then CPU `-ngl 0`.
 */
export const RUNTIME_PACK = {
  id: "runtime-llama",
  name: "Local inference runtime (llama.cpp)",
  badge: "Shared",
  badges: ["Shared runtime"],
  languages: [],
  detail: "The llama.cpp `llama-server` that runs the local model over 127.0.0.1. Installed once, "
    + "shared by grounding, monitoring and the local planner.",
  vramEstimateMiB: 0,
  license: "MIT",
  licenseUrl: "https://github.com/ggml-org/llama.cpp",
  upstreamUrl: "https://github.com/ggml-org/llama.cpp",
  enabledFor: ["grounding", "monitor", "local-plan"],
  releaseRepo: "ggml-org/llama.cpp",
  mirrorUrls: (asset) => githubMirrorUrls("ggml-org/llama.cpp", asset),
  assetPatterns: {
    cuda: (tag) => [
      `llama-${tag}-bin-win-cuda-13.5-x64.zip`,
      `cudart-llama-bin-win-cuda-13.5-x64.zip`,
    ],
    vulkan: (tag) => [`llama-${tag}-bin-win-vulkan-x64.zip`],
    cpu: (tag) => [`llama-${tag}-bin-win-cpu-x64.zip`],
  },
};

/** Every official catalog entry (model packs first, then the shared runtime). */
export function catalogEntries() {
  return [MAIUI_PACK, RUNTIME_PACK];
}

/** The catalog entry for `id`, or null when the id is not an official pack. */
export function catalogEntry(id) {
  return catalogEntries().find((e) => e.id === id) ?? null;
}

/** Total bytes a pack's pinned files occupy on disk (runtime packs report 0 until resolved). */
export function packTotalBytes(entry) {
  return (entry.files ?? []).reduce((n, f) => n + (f.size || 0), 0);
}
