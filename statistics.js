const { startOfWeek } = require("./ranking");

function statistics(events, now = new Date()) {
  const start = startOfWeek(now).getTime();
  const locations = new Map();
  let count = 0;
  for (const event of events) {
    const eventStart = Date.parse(event.start);
    if (eventStart < start || eventStart > now.getTime() || Date.parse(event.end) <= eventStart) continue;
    count++;
    const location = event.location.trim().replace(/\s+/g, " ");
    const id = location.toLocaleLowerCase("fr");
    const item = locations.get(id) || { name: location, count: 0 };
    item.count++;
    locations.set(id, item);
  }
  const highest = Math.max(0, ...[...locations.values()].map((item) => item.count));
  const favoriteLocations = [...locations.values()]
    .filter((item) => item.count === highest)
    .sort((a, b) => a.name.localeCompare(b.name, "fr"))
    .map((item) => item.name);
  return { count, favoriteLocations };
}

module.exports = { statistics };
