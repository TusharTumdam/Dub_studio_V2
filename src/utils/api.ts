export interface NvidiaChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
}

export interface NvidiaChatRequestOptions {
  apiKey: string;
  model?: string;
  messages: NvidiaChatMessage[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
}

/**
 * Service helper to call the NVIDIA API chat completions endpoint via backend proxy
 */
export async function callNvidiaChatCompletion(options: NvidiaChatRequestOptions) {
  const { apiKey, model = 'moonshotai/kimi-k3.1-pro', messages, maxTokens = 16384, temperature = 0.7, topP = 1.0 } = options;

  if (!apiKey) {
    throw new Error('NVIDIA API key is required in provider configuration.');
  }

  const response = await fetch('/api/nvidia/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      apiKey,
      model,
      messages,
      max_tokens: maxTokens,
      temperature,
      top_p: topP,
    }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `NVIDIA API request failed with status ${response.status}`);
  }

  const data = await response.json();
  return data;
}
