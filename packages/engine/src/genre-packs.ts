import type { GenreId, GenrePackManifest } from "@typibook/contracts";

export const GENRE_PACKS: Record<GenreId, GenrePackManifest> = {
  "long-fiction": {
    id: "long-fiction",
    name: "长篇小说",
    description:
      "面向长篇连载与多线叙事：启用双时间轴折叠、四点人物弧光、宽进严验戏剧反讽与写后净室盲读防泄底。",
    symbolKinds: ["character", "location", "item", "secret", "motif"],
    defaultTransparency: "authorial_irony",
    defaultPrivacy: "public",
    enableFactContradictionLint: true,
    enableBlindReader: true,
    enableQualityScoreCritic: true,
    enableCrossDocMotifResonance: true,
    tokenBudget: {
      total: 12000,
      styleSpec: 1400,
      macroMap: 3200,
      epistemic: 2000,
      workingWindow: 5400,
    },
    writerGuidance:
      "兼顾全书蓄势与释放相位，严防局部高潮病；遵守当前 POV 认知红线与称谓映射表；善用沉睡意象池制造草蛇灰线呼应。",
    criticRubrics: [
      "character_voice",
      "pov_purity",
      "subtext_tension",
      "foreshadowing_echo",
      "ai_cliche",
    ],
  },

  "short-fiction": {
    id: "short-fiction",
    name: "短篇与严肃文学",
    description:
      "强调冰山理论、潜台词留白、高纯度作者原声与紧凑场景密度，避免过度设定维护税。",
    symbolKinds: ["character", "location", "motif", "secret"],
    defaultTransparency: "authorial_irony",
    defaultPrivacy: "public",
    enableFactContradictionLint: true,
    enableBlindReader: true,
    enableQualityScoreCritic: true,
    enableCrossDocMotifResonance: true,
    tokenBudget: {
      total: 10000,
      styleSpec: 2000,
      macroMap: 2000,
      epistemic: 1500,
      workingWindow: 4500,
    },
    writerGuidance:
      "重留白与动作潜台词，克制形容词与直白抒情；让意象承担情绪转向，保留作者原声句式节奏。",
    criticRubrics: ["iceberg_subtext", "voice_authenticity", "pacing_density", "ai_cliche"],
  },

  essay: {
    id: "essay",
    name: "随笔与专栏散文",
    description:
      "零设定门槛：关闭事实矛盾报错（允许思想自我演进与推翻），强化跨篇幅母题星座共鸣与文气校准。",
    symbolKinds: ["motif", "concept", "person", "location"],
    defaultTransparency: "authorial_irony",
    defaultPrivacy: "public",
    enableFactContradictionLint: false,
    enableBlindReader: false,
    enableQualityScoreCritic: true,
    enableCrossDocMotifResonance: true,
    tokenBudget: {
      total: 9000,
      styleSpec: 2200,
      macroMap: 2200,
      epistemic: 600,
      workingWindow: 4000,
    },
    writerGuidance:
      "形散神不散，严禁套用总分总公文结构或要点列表腔；主动呼应作者过往随笔中的母题与思考脉络。",
    criticRubrics: ["cliche_detector", "rhythm_variety", "motif_resonance", "self_repetition"],
  },

  diary: {
    id: "diary",
    name: "私人日记",
    description:
      "零设定与强隐私优先：默认开启出站代名化脱敏与私密段 0 字节折叠，关闭质量打分与矛盾报错，只提供温和的心境轨迹回响。",
    symbolKinds: ["person", "location", "mood", "motif"],
    defaultTransparency: "strict_masking",
    defaultPrivacy: "pseudonymize",
    enableFactContradictionLint: false,
    enableBlindReader: false,
    enableQualityScoreCritic: false,
    enableCrossDocMotifResonance: true,
    tokenBudget: {
      total: 7000,
      styleSpec: 1200,
      macroMap: 1800,
      epistemic: 500,
      workingWindow: 3500,
    },
    writerGuidance:
      "尊重作者真实情绪与口语表达，不做居高临下的说教或公文化改写；只作温和陪伴、记忆镜像与轻量润色。",
    criticRubrics: ["mood_echo"],
  },
};

export function getGenrePack(genreId: GenreId): GenrePackManifest {
  return GENRE_PACKS[genreId] ?? GENRE_PACKS["long-fiction"];
}
