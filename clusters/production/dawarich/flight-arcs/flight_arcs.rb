# frozen_string_literal: true

# Synthetic in-flight points for AirTrail flights, so tracks, the map and the
# video studio fly between airports instead of jumping. Run by
# cronjob-flight-arcs.yaml with `bin/rails runner`; idempotent.
#
# For every flight synced from AirTrail (Flight model):
# - finds the flight window: the last fix near the departure airport followed
#   by a fix near the arrival airport, long enough to have flown; without a
#   fix at an airport (photo-only trips), the flight is anchored on the
#   airports, timed from AirTrail or the fix at the other airport;
# - real data wins: only holes wider than HOLE_KM between real fixes inside
#   that window are filled (a fully recorded flight gets nothing, and loses
#   earlier synthetic points), along the flight's AirTrail track when it has
#   one (track_coordinates), else the great circle;
# - stores them in a per-user import "Flight arcs from AirTrail (synthetic)"
#   (delete that import to remove every synthetic point), each point tagged
#   with raw_data {synthetic, flight_id, flight_sig};
# - re-checks every flight each run: regenerates a flight's points when it
#   changes in AirTrail or its holes change (flight_sig), drops points of
#   flights that are gone or now recorded;
# - rebuilds only the tracks around changed flights.
#
# DRY_RUN=1 prints the plan without writing.

require 'digest'

DRY = ENV['DRY_RUN'] == '1'
IMPORT_NAME = 'Flight arcs from AirTrail (synthetic)'
NEAR_M = 60_000
STEP_KM = 15.0
CRUISE_KMH = 820.0
STRAY_M = 25_000 # GPS fixes further than this off the flight path are cell/wifi guesses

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

# The flight window: [last fix near the departure airport, first fix near the
# arrival airport after it], long enough to have flown. Returns
# [window_points, km] with the real points inside the window (ends included),
# or nil when the window is not in the data (yet).
def flight_window(user, flight, import_id)
  from = [flight.from_lat.to_f, flight.from_lon.to_f]
  to = [flight.to_lat.to_f, flight.to_lon.to_f]
  km = GeoDistance.meters(from, to) / 1000.0
  min_gap = (km / CRUISE_KMH * 3600 * 0.8).round
  t0 = (flight.flight_date - 1).beginning_of_day.to_i
  t1 = (flight.flight_date + 2).end_of_day.to_i
  pts = user.points.where(timestamp: t0..t1).where(anomaly: [false, nil])
            .where('import_id IS DISTINCT FROM ?', import_id).order(:timestamp)
            .pluck(:id, :timestamp, Arel.sql('ST_Y(lonlat::geometry)'), Arel.sql('ST_X(lonlat::geometry)'))
  near = ->(pt, ll) { GeoDistance.meters(ll, [pt[2], pt[3]]) <= NEAR_M }
  best = pts.select { |pt| near.(pt, from) }.reverse.filter_map do |a|
    b = pts.find { |pt| pt[1] > a[1] && near.(pt, to) }
    [a, b] if b && (b[1] - a[1]) >= min_gap
  end.min_by { |a, b| b[1] - a[1] }
  return [pts.select { |pt| pt[1].between?(best[0][1], best[1][1]) }, km] if best

  anchored_window(flight, pts, from, to, km, near)
end

# No real fix at one or both airports (e.g. only photos from that trip): anchor
# the flight on the airports themselves. Anchors have id nil and are emitted
# as synthetic points. Times: AirTrail's departure/arrival if set, else from
# the real fix at the arrival (or departure) airport on the day, else midday
# UTC on the flight date. Skipped if real fixes fall inside the flight.
def anchored_window(flight, pts, from, to, km, near)
  air = (km / CRUISE_KMH * 3600).round + 1200
  day = flight.flight_date.beginning_of_day.to_i..flight.flight_date.end_of_day.to_i
  dep = flight.departure_time&.to_i
  arr = flight.arrival_time&.to_i
  dep, arr = PLAN[flight.id] if dep.nil? && arr.nil? && PLAN[flight.id]
  if dep.nil? && arr.nil?
    landed = pts.find { |pt| day.cover?(pt[1]) && near.(pt, to) }
    left = pts.reverse.find { |pt| day.cover?(pt[1]) && near.(pt, from) }
    if landed then arr = landed[1] - 1800
    elsif left then dep = left[1] + 1800
    else dep = flight.flight_date.beginning_of_day.to_i + 12 * 3600 - air / 2
    end
  end
  dep ||= arr - air
  arr ||= dep + air
  return if arr <= dep || arr > Time.current.to_i || pts.any? { |pt| pt[1] > dep && pt[1] < arr }

  [[[nil, dep, *from], [nil, arr, *to]], km]
end

def nearest_index(path, ll)
  path.each_with_index.min_by { |pt, _| GeoDistance.meters(pt, ll) }.last
end

# Holes in the recorded flight wider than HOLE_KM, each filled along the
# flight path (AirTrail track or great circle) between its two real fixes:
# [[lat, lon, ts], ...] per hole. A fully recorded flight has no holes.
HOLE_KM = 100

def fill_holes(window, path)
  window.each_cons(2).filter_map do |p, q|
    pl = [p[2], p[3]]
    ql = [q[2], q[3]]
    hole_km = GeoDistance.meters(pl, ql) / 1000.0
    next if hole_km < HOLE_KM

    i = nearest_index(path, pl)
    j = nearest_index(path, ql)
    middle = i < j ? path[(i + 1)...j] : []
    if middle.empty?
      n = [(hole_km / STEP_KM).ceil, 2].max
      middle = great_circle(*pl, *ql, n)[1...-1]
    end
    line = [pl, *middle, ql]
    # time in the air for this hole, centred in it (an airport-to-airport hole
    # also holds boarding and taxiing at both ends)
    dur = [q[1] - p[1], (hole_km / CRUISE_KMH * 3600).round + 1800].min
    start = p[1] + ((q[1] - p[1]) - dur) / 2
    dists = [0.0]
    line.each_cons(2) { |x, y| dists << dists.last + GeoDistance.meters(x, y) }
    total = dists.last.positive? ? dists.last : 1.0
    # the real fixes at both ends stay; only the points between are synthetic
    line.each_with_index.map { |(la, lo), k| [la, lo, start + (dur * dists[k] / total).round] }[1...-1]
  end.reject(&:empty?)
end

# Fixes inside the window far off the flight path (stale or spliced readings)
# would zigzag the route: flag them as anomalies, as Dawarich's own filter does.
def flag_strays(window, path, label)
  window[1...-1].to_a.filter_map do |pt|
    off = path.map { |ll| GeoDistance.meters(ll, [pt[2], pt[3]]) }.min
    next if off < STRAY_M

    puts "#{label}: stray fix #{pt[0]} #{(off / 1000).round} km off the route#{DRY ? '' : ', flagged as anomaly'}"
    Point.where(id: pt[0]).update_all(anomaly: true) unless DRY
    pt[0]
  end
end

CONNECT_S = 2 * 3600
PLAN = {}

def air_seconds(flight)
  km = GeoDistance.meters([flight.from_lat.to_f, flight.from_lon.to_f], [flight.to_lat.to_f, flight.to_lon.to_f]) / 1000.0
  (km / CRUISE_KMH * 3600).round + 1200
end

# Flights in date order, connections on the same day in chain order.
def chained_flights(user)
  user.flights.order(:flight_date, :departure_time, :id).group_by(&:flight_date).values.flat_map do |day|
    ordered = []
    rest = day.dup
    until rest.empty?
      nxt = rest.find { |f| ordered.last && f.from_code == ordered.last.to_code } ||
            rest.find { |f| rest.none? { |g| g != f && g.to_code == f.from_code } } || rest.first
      ordered << rest.delete(nxt)
    end
    ordered
  end
end

# Untimed connecting flights (A->B->C within a day) are scheduled together:
# back from the first real fix at the final destination (landing 30 min
# before it, CONNECT_S between legs), else forward from the last real fix at
# the start, else forward from midday UTC on the first flight's date.
def plan_journeys(user, flights, import_id)
  flights.slice_when { |a, b| a.to_code != b.from_code || (b.flight_date - a.flight_date) > 1 }.each do |j|
    next if j.size < 2 || j.any? { |f| f.departure_time || f.arrival_time }

    t0 = (j.first.flight_date - 1).beginning_of_day.to_i
    t1 = (j.last.flight_date + 1).end_of_day.to_i
    pts = user.points.where(timestamp: t0..t1).where(anomaly: [false, nil])
              .where('import_id IS DISTINCT FROM ?', import_id).order(:timestamp)
              .pluck(:timestamp, Arel.sql('ST_Y(lonlat::geometry)'), Arel.sql('ST_X(lonlat::geometry)'))
    near = ->(pt, f, side) { GeoDistance.meters([f.send("#{side}_lat").to_f, f.send("#{side}_lon").to_f], [pt[1], pt[2]]) <= NEAR_M }
    start = j.first.flight_date.beginning_of_day.to_i
    land = pts.find { |pt| pt[0] >= start && near.(pt, j.last, :to) }
    left = pts.reverse.find { |pt| pt[0] <= j.last.flight_date.end_of_day.to_i && near.(pt, j.first, :from) }
    times = {}
    if land
      t = land[0] - 1800
      j.reverse_each { |f| times[f.id] = [t - air_seconds(f), t]; t -= air_seconds(f) + CONNECT_S }
    end
    if times.empty? || (left && times[j.first.id][0] < left[0])
      t = left ? left[0] + 1800 : start + 12 * 3600 - air_seconds(j.first) / 2
      j.each { |f| times[f.id] = [t, t + air_seconds(f)]; t += air_seconds(f) + CONNECT_S }
    end
    PLAN.merge!(times)
  end
end

User.joins(:flights).distinct.find_each do |user|
  import = user.imports.find_by(name: IMPORT_NAME)
  existing = import ? import.points.group(Arel.sql("raw_data->>'flight_id'")).maximum(Arel.sql("raw_data->>'flight_sig'")) : {}
  changed = []
  drop = lambda do |fid|
    pts = import.points.where("raw_data->>'flight_id' = ?", fid.to_s)
    changed << pts.pluck(Arel.sql('MIN(timestamp)'), Arel.sql('MAX(timestamp)')).first
    pts.delete_all
  end

  # flights deleted in AirTrail
  (existing.keys.compact - user.flights.pluck(:id).map(&:to_s)).each do |fid|
    puts "user #{user.id}: flight #{fid} gone, removing its points"
    drop.(fid) unless DRY
  end

  flights = chained_flights(user)
  plan_journeys(user, flights, import&.id)
  flights.each do |flight|
    label = "user #{user.id}: #{flight.flight_date} #{flight.flight_number} #{flight.from_code}->#{flight.to_code}"
    window, = flight_window(user, flight, import&.id)
    unless window
      puts "#{label}: not in the GPS data yet, skipped" unless existing.key?(flight.id.to_s)
      next
    end
    path, kind = flight_path(flight)
    strays = flag_strays(window, path, label)
    window = window.reject { |pt| strays.include?(pt[0]) }
    holes = fill_holes(window, path)
    # airport anchors (no real fix there) become synthetic points too
    if window.first[0].nil? && holes.any?
      holes.first.unshift([window.first[2], window.first[3], window.first[1]])
    end
    holes.last.push([window.last[2], window.last[3], window.last[1]]) if window.last[0].nil? && holes.any?
    # signature: the flight as synced from AirTrail plus the real fixes bounding each hole
    sig = Digest::SHA1.hexdigest([flight.updated_at.to_i, holes.map { |h| [h.first[2], h.last[2]] }].to_json)[0, 16]
    had = existing.key?(flight.id.to_s)
    if holes.empty?
      next unless had

      puts "#{label}: now recorded in the GPS data, removing its synthetic points"
      drop.(flight.id) unless DRY
      next
    end
    next if existing[flight.id.to_s] == sig

    rows = holes.flatten(1)
    puts "#{label}: #{rows.size} points in #{holes.size} hole(s) along the #{kind}#{had ? ' (changed, regenerating)' : ''}"
    next if DRY

    import ||= user.imports.create!(name: IMPORT_NAME, skip_background_processing: true, status: :completed)
    drop.(flight.id) if had
    now = Time.current
    # Tracks are built per tracker: share the tracker of the real fixes around
    # the flight, or the arc becomes a second track overlapping the real one.
    tracker = user.points.where.not(tracker_id: nil).where(timestamp: ..rows.first[2])
                  .order(timestamp: :desc).pick(:tracker_id) ||
              user.points.where.not(tracker_id: nil).order(:timestamp).pick(:tracker_id)
    Point.insert_all(rows.map do |la, lo, ts|
      { user_id: user.id, import_id: import.id, tracker_id: tracker, lonlat: "POINT(#{lo.round(6)} #{la.round(6)})", timestamp: ts,
        raw_data: { 'synthetic' => 'airtrail_flight', 'flight_id' => flight.id.to_s, 'flight_sig' => sig },
        reverse_geocoded_at: now, created_at: now, updated_at: now }
    end)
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
