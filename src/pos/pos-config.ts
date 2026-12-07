import type { PosConfig, PosLink } from '../entities/site.entity'

export const DEFAULT_POS_CONFIG: Required<PosConfig> = {
  autoSend: true,
  autoPrint: true,
  titlePrefix: 'ONLINE',
}

export function resolvePosConfig(override?: PosConfig | null): Required<PosConfig> {
  if (!override) return DEFAULT_POS_CONFIG
  return {
    autoSend: override.autoSend ?? DEFAULT_POS_CONFIG.autoSend,
    autoPrint: override.autoPrint ?? DEFAULT_POS_CONFIG.autoPrint,
    titlePrefix: override.titlePrefix ?? DEFAULT_POS_CONFIG.titlePrefix,
  }
}

/** The owner's settings without the token facts, which only the service writes. */
export function posBehaviour(config?: PosConfig | null): PosConfig {
  return { autoSend: config?.autoSend, autoPrint: config?.autoPrint, titlePrefix: config?.titlePrefix }
}

export function posLink(config?: PosLink | null): PosLink {
  return { tokenSource: config?.tokenSource, rejectedAt: config?.rejectedAt }
}
