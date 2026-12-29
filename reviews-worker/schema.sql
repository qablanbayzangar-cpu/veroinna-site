-- Таблицы сервера отзывов VEROINNA (Cloudflare D1)
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL,
  rating INTEGER NOT NULL,
  text TEXT NOT NULL,
  photos TEXT NOT NULL DEFAULT '[]',      -- JSON-массив id фото в KV
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  created_at TEXT NOT NULL,
  published_at TEXT,
  ip_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS reviews_status ON reviews(status, published_at);

-- Ограничение частоты (отправка отзывов и попытки входа)
CREATE TABLE IF NOT EXISTS hits (
  kind TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hits_lookup ON hits(kind, ip_hash, at);
