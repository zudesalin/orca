// The portrait presets' names: the picker shows each as a persona, named in every locale.
import type { BotMascotId } from '../bot-avatar'

export type BotPresetName = { key: string; fallback: string }

/** Each portrait preset's locale key and English fallback, by mascot id. */
export const BOT_PRESET_NAMES: Partial<Record<BotMascotId, BotPresetName>> = {
  U1: { key: 'bots.new.mascotScholar', fallback: 'Scholar' },
  U2: { key: 'bots.new.mascotDesigner', fallback: 'Designer' },
  U3: { key: 'bots.new.mascotEngineer', fallback: 'Engineer' },
  U4: { key: 'bots.new.mascotArtist', fallback: 'Artist' },
  U5: { key: 'bots.new.mascotDetective', fallback: 'Detective' },
  U6: { key: 'bots.new.mascotChef', fallback: 'Chef' },
  U7: { key: 'bots.new.mascotExplorer', fallback: 'Explorer' },
  U8: { key: 'bots.new.mascotMusician', fallback: 'Musician' },
  U9: { key: 'bots.new.mascotDoctor', fallback: 'Doctor' },
  U10: { key: 'bots.new.mascotAthlete', fallback: 'Athlete' },
  U11: { key: 'bots.new.mascotLead', fallback: 'Studio lead' },
  U12: { key: 'bots.new.mascotNaturalist', fallback: 'Naturalist' }
}

/** A preset's name, or null for the original mascots. */
export function botPresetName(id: BotMascotId): BotPresetName | null {
  return BOT_PRESET_NAMES[id] ?? null
}
