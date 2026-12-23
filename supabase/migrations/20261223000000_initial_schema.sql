-- Canonical schema for Dynamic Train ETA (fresh hosted Supabase project).
-- Apply with Supabase SQL editor or `supabase db push`.

create table if not exists public.trains (
  train_number text primary key,
  train_name text,
  train_type text,
  source_station text,
  destination_station text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stations (
  station_code text primary key,
  station_name text not null,
  city text,
  state text,
  latitude double precision,
  longitude double precision,
  created_at timestamptz not null default now()
);

create table if not exists public.routes (
  train_number text not null,
  station_sequence integer not null,
  station_code text not null,
  station_name text,
  distance_from_source numeric(10, 2),
  distance_from_origin_km numeric(10, 2),
  scheduled_arrival text,
  scheduled_departure text,
  halt_minutes numeric(8, 2),
  is_halt boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (train_number, station_sequence)
);

create table if not exists public.train_history (
  id bigint generated always as identity primary key,
  train_number text not null,
  train_name text,
  journey_date date not null,
  station_sequence integer not null,
  station_code text,
  station_name text,
  city text,
  state text,
  latitude double precision,
  longitude double precision,
  scheduled_arrival timestamptz,
  actual_arrival timestamptz,
  scheduled_departure timestamptz,
  actual_departure timestamptz,
  arrival_delay_minutes numeric(8, 2),
  departure_delay_minutes numeric(8, 2),
  delay_minutes numeric(8, 2),
  distance_from_origin_km numeric(10, 2),
  distance_from_last_station_km numeric(10, 2),
  distance_remaining_km numeric(10, 2),
  speed_kmph numeric(8, 2),
  previous_station text,
  current_station text,
  next_station text,
  next_station_code text,
  next_station_sequence integer,
  station_status text,
  running_status text,
  is_halt boolean not null default false,
  is_current_location boolean not null default false,
  captured_at timestamptz not null,
  api_updated_at timestamptz,
  created_at timestamptz not null default now(),
  constraint train_history_unique_obs
    unique (train_number, journey_date, station_sequence, captured_at)
);

create table if not exists public.train_current_status (
  id bigint generated always as identity primary key,
  train_number text not null,
  journey_date date not null,
  train_name text,
  current_station_code text,
  current_station_name text,
  current_station_sequence integer,
  previous_station text,
  next_station text,
  next_station_code text,
  next_station_sequence integer,
  delay_minutes numeric(8, 2),
  speed_kmph numeric(8, 2),
  distance_remaining_km numeric(10, 2),
  latitude double precision,
  longitude double precision,
  running_status text,
  status text,
  is_halt boolean not null default false,
  last_station_code text,
  observed_at timestamptz,
  captured_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint train_current_status_unique_journey
    unique (train_number, journey_date)
);

create table if not exists public.predictions (
  id bigint generated always as identity primary key,
  train_number text not null,
  journey_date date not null,
  current_station_code text,
  target_station_code text not null,
  distance_remaining_km numeric(10, 2),
  stations_remaining integer,
  effective_speed_kmph numeric(8, 2),
  travel_time_minutes numeric(10, 2),
  estimated_arrival timestamptz,
  current_delay_minutes numeric(8, 2),
  predicted_delay_minutes numeric(8, 2),
  delay_explanation jsonb,
  confidence text,
  ml_model_used boolean not null default false,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint predictions_unique_target
    unique (train_number, journey_date, target_station_code)
);
