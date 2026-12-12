# Dinora Real Audio Tracks Directory

Drop real, royalty-free `.mp3` tracks into the category-locked pillar directories below.
Synthetic sine-wave audio has been permanently removed. If a directory contains no `.mp3` files,
Dinora sets `musicBedUrl: null` on cards in that pillar rather than generating fake tones.

- `audio/billionaire/` — Cinematic dark ambient, lo-fi wealth, quiet focus beats (`billionaire_mindset`)
- `audio/biography/` — Inspirational orchestral, piano, deep documentary themes (`legends_biography`)
- `audio/reality/` — Soulful acoustic guitar, emotional lo-fi, reflective rain/piano (`life_reality` & fallback for `poetry`)
- `audio/bhakti/` — Flute, sitar, temple bells, peaceful Sufi/Gurbani instrumentals (`bhakti_daily`)
- `audio/morning/` — Bright morning flute, gentle sunrise melodies (`morning_festival`)
- `audio/poetry/` — Gazal instrumental, sarangi, soft midnight piano (`poetry_shayari`, falls back to `audio/reality/` if empty)
