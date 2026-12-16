// Recommended models (Ollama library names). Sizes are the approximate download size of the default quantization.
// They are estimates: the Models screen checks the real size after download and compares it with your GPU.
'use strict';
module.exports = [
  { name: 'qwen3:8b', title: 'Qwen3 8B', gb: 5.2, ctx: 40960, tags: ['coding', 'reasoning', 'small'], note: 'Fast and light. Good for small tasks.' },
  { name: 'qwen3:14b', title: 'Qwen3 14B', gb: 9.3, ctx: 40960, tags: ['coding', 'reasoning'], note: 'Good balance for 12 to 16 GB cards.' },
  { name: 'qwen3:30b', title: 'Qwen3 30B (MoE, 3B active)', gb: 19, ctx: 262144, tags: ['coding', 'reasoning', 'moe'], note: 'Mixture of experts: fast for its size, needs about 20 GB.' },
  { name: 'qwen3:32b', title: 'Qwen3 32B', gb: 20, ctx: 40960, tags: ['coding', 'reasoning'], note: 'Strong, needs a 24 GB card with a small memory window.' },
  { name: 'qwen3-coder:30b', title: 'Qwen3 Coder 30B (MoE)', gb: 19, ctx: 262144, tags: ['coding', 'moe'], note: 'Built for coding agents.' },
  { name: 'qwen2.5-coder:7b', title: 'Qwen2.5 Coder 7B', gb: 4.7, ctx: 32768, tags: ['coding', 'small'], note: 'Light coding model.' },
  { name: 'qwen2.5-coder:14b', title: 'Qwen2.5 Coder 14B', gb: 9.0, ctx: 32768, tags: ['coding'], note: 'Solid coder for mid-range cards.' },
  { name: 'qwen2.5-coder:32b', title: 'Qwen2.5 Coder 32B', gb: 20, ctx: 32768, tags: ['coding'], note: 'Best of the Qwen2.5 coders; needs 24 GB.' },
  { name: 'devstral:24b', title: 'Devstral 24B', gb: 14, ctx: 131072, tags: ['coding', 'agent'], note: 'Made for software-engineering agents.' },
  { name: 'gpt-oss:20b', title: 'gpt-oss 20B', gb: 14, ctx: 131072, tags: ['reasoning', 'moe'], note: 'Open-weight reasoning model, fits 16 GB.' },
  { name: 'deepseek-r1:14b', title: 'DeepSeek R1 14B', gb: 9.0, ctx: 131072, tags: ['reasoning'], note: 'Thinks at length; can hit output limits.' },
  { name: 'deepseek-r1:32b', title: 'DeepSeek R1 32B', gb: 20, ctx: 131072, tags: ['reasoning'], note: 'Needs 24 GB.' },
  { name: 'gemma3:12b', title: 'Gemma 3 12B', gb: 8.1, ctx: 131072, tags: ['general'], note: 'General model, weaker at tool use.' },
  { name: 'gemma3:27b', title: 'Gemma 3 27B', gb: 17, ctx: 131072, tags: ['general'], note: 'General model for 24 GB cards.' },
  { name: 'llama3.1:8b', title: 'Llama 3.1 8B', gb: 4.9, ctx: 131072, tags: ['general', 'small'], note: 'Light general model.' },
  { name: 'phi4:14b', title: 'Phi-4 14B', gb: 9.1, ctx: 16384, tags: ['reasoning'], note: 'Small memory window (16k).' }
];
