// These GGUF builds require llamAmpere, a PLE table and a vision projector.
// Keep them out of the Ollama pull and upgrade paths.
const profiles = [
  { vram: 6, build: '8GB-2.9bpw', ram: 13, experimental: true },
  { vram: 8, build: '8GB-2.9bpw', ram: 13, experimental: false },
  { vram: 10, build: '10GB-3.1bpw', ram: 14, experimental: false },
  { vram: 12, build: '12GB-3.5bpw', ram: 16, experimental: false },
];

export function qwen4Profile(gb?: number, gpu?: string) {
  if (gpu && !/RTX\s*30\d\d/i.test(gpu)) return undefined;
  return profiles.find(p => p.vram === gb);
}
