-- Row level security and lookup indexes.
-- Anonymous/authenticated clients can read; writes are expected through the service-role key.

alter table public.trains enable row level security;
alter table public.stations enable row level security;
alter table public.routes enable row level security;
alter table public.train_history enable row level security;
alter table public.train_current_status enable row level security;
alter table public.predictions enable row level security;

drop policy if exists "public_read_trains" on public.trains;
drop policy if exists "public_read_stations" on public.stations;
drop policy if exists "public_read_routes" on public.routes;
drop policy if exists "public_read_train_history" on public.train_history;
drop policy if exists "public_read_train_current_status" on public.train_current_status;
drop policy if exists "public_read_predictions" on public.predictions;

create policy "public_read_trains"
  on public.trains for select to anon, authenticated using (true);

create policy "public_read_stations"
  on public.stations for select to anon, authenticated using (true);

create policy "public_read_routes"
  on public.routes for select to anon, authenticated using (true);

create policy "public_read_train_history"
  on public.train_history for select to anon, authenticated using (true);

create policy "public_read_train_current_status"
  on public.train_current_status for select to anon, authenticated using (true);

create policy "public_read_predictions"
  on public.predictions for select to anon, authenticated using (true);

create index if not exists idx_train_history_number_date
  on public.train_history (train_number, journey_date);

create index if not exists idx_train_history_number_seq
  on public.train_history (train_number, station_sequence);

create index if not exists idx_train_history_current_loc
  on public.train_history (train_number, journey_date, is_current_location)
  where is_current_location = true;

create index if not exists idx_train_history_captured_at
  on public.train_history (captured_at desc);

create index if not exists idx_train_history_api_updated_at
  on public.train_history (api_updated_at desc);

create index if not exists idx_train_current_status_lookup
  on public.train_current_status (train_number, journey_date);

create index if not exists idx_predictions_train_journey
  on public.predictions (train_number, journey_date);

create index if not exists idx_routes_train_seq
  on public.routes (train_number, station_sequence);
