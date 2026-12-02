function startOfWeek(now) {
  const weekStart = new Date(now);
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
  return weekStart;
}

function ranking(events, now = new Date()) {
  const weekStart = startOfWeek(now);
  const groups = new Map();

  for (const event of events) {
    for (const attendance of event.attendance || []) {
      const start = Math.max(weekStart.getTime(), Date.parse(event.start), Date.parse(attendance.joined));
      const end = Math.min(now.getTime(), Date.parse(event.end), attendance.left ? Date.parse(attendance.left) : Infinity);
      if (!(end > start)) continue;
      const identity = attendance.name.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
      if (!groups.has(identity)) groups.set(identity, { name: attendance.name, intervals: [] });
      groups.get(identity).intervals.push([start, end]);
    }
  }

  return [...groups.values()].map(({ name, intervals }) => {
    intervals.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [start, end] = intervals[0];
    for (const [nextStart, nextEnd] of intervals.slice(1)) {
      if (nextStart <= end) {
        end = Math.max(end, nextEnd);
      } else {
        total += end - start;
        [start, end] = [nextStart, nextEnd];
      }
    }
    return { name, milliseconds: total + end - start };
  }).sort((a, b) => b.milliseconds - a.milliseconds || a.name.localeCompare(b.name, "fr")).slice(0, 10);
}

module.exports = { ranking, startOfWeek };
