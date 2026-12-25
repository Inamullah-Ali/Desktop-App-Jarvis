let modelLoading: Promise<void> | null = null
let extractVoiceEmbedding: ((samples: Float32Array) => Promise<number[]>) | null = null

export async function loadVoiceModel(): Promise<void> {
  if (extractVoiceEmbedding) return
  if (modelLoading) return modelLoading

  modelLoading = (async () => {
    console.log('[Voice] Loading WavLM model (Offline)...')
    const { AutoProcessor, AutoModel, env } = await import('@huggingface/transformers')
    const wasmBackend = env.backends.onnx.wasm
    if (wasmBackend) {
      wasmBackend.numThreads = 1
      wasmBackend.proxy = false
    }
    env.allowLocalModels = false

    const processor = await AutoProcessor.from_pretrained('Xenova/wavlm-base-plus-sv')
    const model = await AutoModel.from_pretrained('Xenova/wavlm-base-plus-sv')
    extractVoiceEmbedding = async (samples) => {
      const inputs = await processor(samples)
      const output = await model(inputs)
      const embeddings = output.embeddings ?? output.last_hidden_state
      if (!embeddings) throw new Error('Voice model returned no speaker embedding')
      const data = embeddings.data ? Array.from(embeddings.data) : Array.from(embeddings)
      return data.map(Number)
    }
    console.log('[Voice] WavLM model loaded')
  })().catch((error: unknown) => {
    modelLoading = null
    throw error
  })

  return modelLoading
}

export async function getVoiceEmbeddingFromSamples(samples: Float32Array): Promise<number[]> {
  await loadVoiceModel()
  if (!extractVoiceEmbedding) throw new Error('Voice verification model did not initialize')
  return extractVoiceEmbedding(samples)
}

export async function getVoiceEmbedding(audioBlob: Blob): Promise<number[]> {
  const arrayBuffer = await audioBlob.arrayBuffer()
  const audioContext = new AudioContext({ sampleRate: 16_000 })
  try {
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer)
    return await getVoiceEmbeddingFromSamples(audioBuffer.getChannelData(0))
  } finally {
    await audioContext.close()
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
