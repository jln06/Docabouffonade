// Mises à jour des applis : latest.json et les binaires sont déposés dans data/releases (sans reconstruire l'image).
const fs = require("node:fs");
const path = require("node:path");

const TYPES = { android: "application/vnd.android.package-archive", windows: "application/octet-stream" };

function createUpdates(directory) {
  function latest() {
    const result = {};
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, "latest.json"), "utf8"));
      for (const platform of Object.keys(TYPES)) {
        const { version, file } = manifest[platform] || {};
        if (/^\d+\.\d+\.\d+$/.test(version) && typeof file === "string" && path.basename(file) === file &&
            fs.existsSync(path.join(directory, file))) result[platform] = { version, file };
      }
    } catch (error) {
      if (error.code !== "ENOENT") console.error("latest.json illisible :", error.message);
    }
    return result;
  }
  // Seuls les fichiers nommés dans latest.json sont téléchargeables.
  function send(res, platform, headers) {
    const release = Object.hasOwn(TYPES, platform) ? latest()[platform] : undefined;
    if (!release) return false;
    const filePath = path.join(directory, release.file);
    res.writeHead(200, { ...headers, "Content-Type": TYPES[platform], "Content-Length": fs.statSync(filePath).size,
      "Content-Disposition": `attachment; filename="${release.file.replace(/[^\w.-]/g, "_")}"`, "Cache-Control": "no-store" });
    require("node:stream").pipeline(fs.createReadStream(filePath), res, () => {});
    return true;
  }
  return { latest, send };
}

module.exports = { createUpdates };
