-- Jornadas especiales con un solo equipo: { "lunes": equipoId }. Esa jornada el mercado solo tiene a ese equipo,
-- sin límite de 2 por equipo y sin bloqueos de la jornada anterior.
alter table public.fantasy_config add column if not exists solo jsonb not null default '{}'::jsonb;
