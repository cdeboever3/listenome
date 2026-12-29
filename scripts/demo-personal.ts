// Fictional listening notes for the shipped demo. No private input and no external research.
import type { ReleasedPick } from '../src/editorial/contract.ts'
import { researchVersion } from '../src/editorial/research.ts'

const notes = [
  ['night-ferry', 'Night Ferry', 'All Runs Cancelled', 'Passenger in Blue',
    'The last train is keeping time',
    'You keep coming back to “Passenger in Blue.” Try it once more, this time following the soft knock behind the vocal. The band built the pulse from a train door catching in its frame. When the drums drop out, see if you can still feel the carriage moving.',
    'The band describes recording the door on the way home from rehearsal.'],
  ['field-index', 'Field Index', 'Common Ground', 'Marker Stones',
    'Follow the birds into the chorus',
    'Return to “Marker Stones” with headphones. The field recording starts well before the first chord. When the voices come in, listen for a little upward turn that answers the birds outside.',
    'The opening recording was made at the edge of an orchard.'],
  ['glass-orchard', 'Glass Orchard', 'Greenhouse Songs', 'Early Fruit',
    'One voice on each side of the glass',
    'On “Early Fruit,” try listening to just the left channel, then both. The two vocal takes part company on the ends of words. That slight delay gives the tune its lopsided swing.',
    'The singers tracked the same part separately, a day apart.'],
  ['juniper-static', 'Juniper Static', 'Buried Wires', 'Amber Dial',
    'A radio hiding in the rhythm section',
    'Start again with “Amber Dial.” Try counting along with the bursts of static between the bass notes. A recording of a radio searching for a station does the job of a hi-hat here.',
    'The session notes credit a shortwave receiver alongside the drum kit.'],
  ['sable-cinema', 'Sable Cinema', 'After the Matinee', 'Subtitles',
    'Watch the scene change with your eyes closed',
    'Give “Subtitles” another spin and follow the piano instead of the strings. Its little figure stays put as the chords shift around it. By the end it feels like a question.',
    'The score uses the same piano figure across three scenes.'],
] as const

export function demoPersonal(): ReleasedPick[] {
  return notes.map(([artist, name, title, song, headline, description, summary], i) => ({
    artist, category: 'deeper', headline, description, confidence: 'medium', limitations: 'Fictional example.',
    start: { kind: 'album', key: artist + (i === 0 || i === 3 ? '-2' : '-1'), title, support: 'our_suggestion' },
    familiar: [artist], evidence: [], claims: [],
    research: { version: researchVersion, friendSong: null, recipientSongs: ['recording-' + artist + ['-2-1','-1-1','-1-2','-2-3','-1-2'][i]],
      sources: [{ title: name + ' · ' + song + ' session notes', basis: 'fact', url: 'https://example.org/demo-' + artist,
        accessed: '2026-01-01', summary }] },
  }))
}
