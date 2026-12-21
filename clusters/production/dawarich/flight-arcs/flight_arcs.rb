# frozen_string_literal: true

# Synthetic in-flight points for AirTrail flights, so tracks, the map and the
# video studio fly between airports instead of jumping. Run by
# cronjob-flight-arcs.yaml with `bin/rails runner`; idempotent.
#
# For every flight synced from AirTrail (Flight model):
# - finds the GPS gap: the last fix near the departure airport followed by a
#   fix near the arrival airport, long enough to have flown;
# - fills it with points along the flight's AirTrail track when it has one
#   (track_coordinates), else along the great circle between the airports;
# - stores them in a per-user import "Flight arcs from AirTrail (synthetic)"
#   (delete that import to remove every synthetic point), each point tagged
#   with raw_data {synthetic, flight_id, flight_sig};
# - regenerates a flight's points when the flight changes in AirTrail
#   (flight_sig = updated_at), and drops points of flights that are gone;
# - rebuilds only the tracks around changed flights.
#
# DRY_RUN=1 prints the plan without writing.

DRY = ENV['DRY_RUN'] == '1'
IMPORT_NAME = 'Flight arcs from AirTrail (synthetic)'
NEAR_M = 60_000
STEP_KM = 15.0
CRUISE_KMH = 820.0
STRAY_M = 100_000

def great_circle(lat1, lon1, lat2, lon2, n)
  r = Math::PI / 180
  p1 = [lat1 * r, lon1 * r]
  p2 = [lat2 * r, lon2 * r]
  d = 2 * Math.asin(Math.sqrt(Math.sin((p2[0] - p1[0]) / 2)**2 +
                              Math.cos(p1[0]) * Math.cos(p2[0]) * Math.sin((p2[1] - p1[1]) / 2)**2))
  return Array.new(n + 1) { [lat1, lon1] } if d.zero?

  (0..n).map do |i|
    f = i.fdiv(n)
    a = Math.sin((1 - f) * d) / Math.sin(d)
    b = Math.sin(f * d) / Math.sin(d)
    x = a * Math.cos(p1[0]) * Math.cos(p1[1]) + b * Math.cos(p2[0]) * Math.cos(p2[1])
    y = a * Math.cos(p1[0]) * Math.sin(p1[1]) + b * Math.cos(p2[0]) * Math.sin(p2[1])
    z = a * Math.sin(p1[0]) + b * Math.sin(p2[0])
    [Math.atan2(z, Math.sqrt(x * x + y * y)) / r, Math.atan2(y, x) / r]
  end
end

# [[lat, lon], ...] for the flight: its AirTrail track if synced, else a great circle.
def flight_path(flight)
  track = Array(flight.track_coordinates).filter_map do |lon, lat|
    [lat.to_f, lon.to_f] if lat.is_a?(Numeric) && lon.is_a?(Numeric)
  end
  return [track, 'track'] if track.size >= 2

  from = [flight.from_lat.to_f, flight.from_lon.to_f]
  to = [flight.to_lat.to_f, flight.to_lon.to_f]
  n = [(GeoDistance.meters(from, to) / 1000.0 / STEP_KM).ceil, 2].max
  [great_circle(*from, *to, n), 'great circle']
end

# [gap_start, gap_end] unix seconds of the GPS gap the flight fills, or nil.
def gps_gap(user, flight, import_id)
  from = [flight.from_lat.to_f, flight.from_lon.to_f]
  to = [flight.to_lat.to_f, flight.to_lon.to_f]
  km = GeoDistance.meters(from, to) / 1000.0
  min_gap = (km / CRUISE_KMH * 3600 * 0.8).round
  t0 = (flight.flight_date - 1).beginning_of_day.to_i
  t1 = (flight.flight_date + 2).end_of_day.to_i
  pts = user.points.where(timestamp: t0..t1).where(anomaly: [false, nil])
            .where('import_id IS DISTINCT FROM ?', import_id).order(:timestamp)
            .pluck(:timestamp, Arel.sql('ST_Y(lonlat::geometry)'), Arel.sql('ST_X(lonlat::geometry)'))
  near_from = pts.select { |_, la, lo| GeoDistance.meters(from, [la, lo]) <= NEAR_M }
  near_to = pts.select { |_, la, lo| GeoDistance.meters(to, [la, lo]) <= NEAR_M }
  best = near_from.reverse.filter_map do |a|
    b = near_to.find { |t, *| t > a[0] }
    [a[0], b[0]] if b && (b[0] - a[0]) >= min_gap
  end.min_by { |a, b| b - a }
  best && [best, km]
end

def place_in_gap(path, gap_start, gap_end, km)
  dur = [gap_end - gap_start, (km / CRUISE_KMH * 3600).round + 1800].min
  start = gap_start + ((gap_end - gap_start) - dur) / 2
  dists = [0.0]
  path.each_cons(2) { |a, b| dists << dists.last + GeoDistance.meters(a, b) }
  total = dists.last.positive? ? dists.last : 1.0
  path.each_with_index.map { |(la, lo), i| [la, lo, start + (dur * dists[i] / total).round] }
end

User.joins(:flights).distinct.find_each do |user|
  import = user.imports.find_by(name: IMPORT_NAME)
  existing = import ? import.points.group(Arel.sql("raw_data->>'flight_id'")).maximum(Arel.sql("raw_data->>'flight_sig'")) : {}
  changed = []

  # flights deleted in AirTrail
  gone = existing.keys.compact - user.flights.pluck(:id).map(&:to_s)
  gone.each do |fid|
    puts "user #{user.id}: flight #{fid} gone, removing its points"
    next if DRY

    pts = import.points.where("raw_data->>'flight_id' = ?", fid)
    changed << pts.pluck(Arel.sql('MIN(timestamp)'), Arel.sql('MAX(timestamp)')).first
    pts.delete_all
  end

  user.flights.order(:flight_date).each do |flight|
    sig = flight.updated_at.to_i.to_s
    label = "user #{user.id}: #{flight.flight_date} #{flight.flight_number} #{flight.from_code}->#{flight.to_code}"
    next if existing[flight.id.to_s] == sig

    gap, km = gps_gap(user, flight, import&.id)
    unless gap
      puts "#{label}: no GPS gap found yet, skipped"
      next
    end
    path, kind = flight_path(flight)
    rows = place_in_gap(path, *gap, km)
    puts "#{label}: #{rows.size} points along the #{kind}#{existing.key?(flight.id.to_s) ? ' (flight changed, regenerating)' : ''}"
    next if DRY

    import ||= user.imports.create!(name: IMPORT_NAME, skip_background_processing: true, status: :completed)
    old = import.points.where("raw_data->>'flight_id' = ?", flight.id.to_s)
    changed << old.pluck(Arel.sql('MIN(timestamp)'), Arel.sql('MAX(timestamp)')).first if old.exists?
    old.delete_all
    now = Time.current
    Point.insert_all(rows.map do |la, lo, ts|
      { user_id: user.id, import_id: import.id, lonlat: "POINT(#{lo.round(6)} #{la.round(6)})", timestamp: ts,
        raw_data: { 'synthetic' => 'airtrail_flight', 'flight_id' => flight.id.to_s, 'flight_sig' => sig },
        reverse_geocoded_at: now, created_at: now, updated_at: now }
    end)
    # stray fixes far off the flight path inside the flight window would zigzag the route
    user.points.where(timestamp: (rows.first[2] - 1800)..(rows.last[2] + 1800)).where.not(import_id: import.id)
        .where(anomaly: [false, nil]).find_each do |pt|
      off = rows.map { |la, lo, _| GeoDistance.meters([la, lo], [pt.lat, pt.lon]) }.min
      next if off < STRAY_M

      pt.update_columns(anomaly: true)
      puts "  flagged stray fix #{pt.id} (#{(off / 1000).round} km off the route)"
    end
    changed << [rows.first[2], rows.last[2]]
  end

  next if DRY || changed.compact.empty?

  changed.compact.each do |s, e|
    Tracks::ParallelGeneratorJob.perform_later(user.id, start_at: Time.zone.at(s - 12.hours),
                                                        end_at: Time.zone.at(e + 12.hours), mode: :bulk)
  end
  Points::TileEpoch.bump(user.id)
  Stats::FullRecalculationJob.perform_later(user.id)
  puts "user #{user.id}: #{changed.compact.size} track rebuild(s) queued, tiles bumped, stats queued"
end
