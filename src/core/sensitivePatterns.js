export const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|bearer|token|secret|password|passwd|authorization|credential|private[_-]?key)/i;

export const SENSITIVE_VALUE_PATTERN =
  /(?:(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}|(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{6,}|(?<![A-Za-z0-9])Basic\s+[A-Za-z0-9+/=]{8,})/i;
