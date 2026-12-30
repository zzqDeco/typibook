export interface EmbeddingProvider {
  readonly dims: number;
  embed(text: string): Promise<Float32Array> | Float32Array;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Extracts normalized lexical tokens combining CJK unigrams, CJK bigrams, and Latin/numeric words.
 * Pure TypeScript, deterministic across all runtimes.
 */
export function extractSearchTokens(text: string): string[] {
  const tokens: string[] = [];
  if (!text) return tokens;

  const lower = text.toLowerCase();

  // Latin / numeric words
  const latinMatches = lower.match(/[a-z0-9_]+/g);
  if (latinMatches) {
    for (const word of latinMatches) {
      tokens.push(word);
    }
  }

  // CJK unigrams and contiguous CJK bigrams
  let prevCjk: string | null = null;
  for (const ch of lower) {
    if (CJK_CHAR_RE.test(ch)) {
      tokens.push(ch);
      if (prevCjk !== null) {
        tokens.push(prevCjk + ch);
      }
      prevCjk = ch;
    } else {
      prevCjk = null;
    }
  }

  return tokens;
}

/**
 * Pure-TS deterministic feature-hash embedder (CJK bigrams + unigrams + Latin tokens)
 * projected into an L2-normalized Float32Array with zero external/native dependencies.
 */
export function computeLocalEmbedding(text: string, dims = 128): Float32Array {
  const vec = new Float32Array(dims);
  if (!text || dims <= 0) return vec;

  const lower = text.toLowerCase();
  const useSplitSubspaces = dims >= 16;
  const cjkDims = useSplitSubspaces ? Math.floor(dims * 0.75) : dims;
  const latinOffset = useSplitSubspaces ? cjkDims : 0;
  const latinDims = useSplitSubspaces ? dims - cjkDims : dims;

  const addFeature = (
    feature: string,
    weight: number,
    offset: number,
    span: number,
  ): void => {
    const h1 = fnv1a32(feature, 0x811c9dc5);
    const h2 = fnv1a32(feature, 0x9e3779b1);
    const idx = offset + (h1 % span);
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  // Latin / numeric tokens + character 3-grams for partial stem recall
  const latinMatches = lower.match(/[a-z0-9_]+/g);
  if (latinMatches) {
    for (const word of latinMatches) {
      addFeature(`w:${word}`, 1.5, latinOffset, latinDims);
      if (word.length >= 4) {
        for (let i = 0; i <= word.length - 3; i++) {
          addFeature(`g3:${word.slice(i, i + 3)}`, 0.45, latinOffset, latinDims);
        }
      }
    }
  }

  // CJK unigrams + bigrams
  let prevCjk: string | null = null;
  for (const ch of lower) {
    if (CJK_CHAR_RE.test(ch)) {
      addFeature(`c1:${ch}`, 1.0, 0, cjkDims);
      if (prevCjk !== null) {
        addFeature(`c2:${prevCjk}${ch}`, 1.6, 0, cjkDims);
      }
      prevCjk = ch;
    } else {
      prevCjk = null;
    }
  }

  // L2 normalize
  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    normSq += vec[i] * vec[i];
  }
  if (normSq > 0) {
    const invNorm = 1 / Math.sqrt(normSq);
    for (let i = 0; i < dims; i++) {
      vec[i] *= invNorm;
    }
  }

  return vec;
}

/**
 * Exact cosine similarity between two Float32Array vectors.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class LocalHashEmbeddingProvider implements EmbeddingProvider {
  readonly dims: number;

  constructor(dims = 128) {
    this.dims = dims;
  }

  embed(text: string): Float32Array {
    return computeLocalEmbedding(text, this.dims);
  }
}
