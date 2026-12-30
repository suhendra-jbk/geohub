//! Reads a 3D Tiles archive (`.zip` or `.3tz`): where each file in it is, and where on earth the
//! model stands. Nothing is unpacked.

use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::Path;

use serde::Deserialize;

use crate::error::AppError;

const MAX_FILES: usize = 200_000;
const MAX_TILESET_BYTES: u64 = 64 << 20;
const TILESET: &str = "tileset.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    None,
    /// Compressed by the archive.
    Deflate,
    /// The file itself is gzip, as some tilers write them.
    Gzip,
}

impl Encoding {
    pub fn as_str(self) -> &'static str {
        match self {
            Encoding::None => "none",
            Encoding::Deflate => "deflate",
            Encoding::Gzip => "gzip",
        }
    }
}

/// One file of the archive, with its path relative to `tileset.json`.
#[derive(Debug)]
pub struct Entry {
    pub path: String,
    pub offset: u64,
    pub stored_size: u64,
    pub size: u64,
    pub crc32: u32,
    pub encoding: Encoding,
}

#[derive(Debug, PartialEq)]
pub struct Place {
    /// West, south, east, north in degrees.
    pub bounds: [f64; 4],
    /// Lowest and highest metres above the WGS84 ellipsoid (not above sea level).
    pub heights: [f64; 2],
}

#[derive(Debug)]
pub struct Archive {
    pub entries: Vec<Entry>,
    pub version: String,
    pub place: Place,
}

pub fn read(path: &Path) -> Result<Archive, AppError> {
    let file = File::open(path).map_err(|e| AppError::internal(format!("open {}: {e}", path.display())))?;
    let len = file.metadata().map_err(AppError::internal)?.len();
    let mut zip = zip::ZipArchive::new(BufReader::new(file)).map_err(unreadable)?;
    if zip.len() > MAX_FILES {
        return Err(AppError::bad(format!("arsip berisi lebih dari {MAX_FILES} berkas")));
    }

    // Archives made from a folder have everything one level down.
    let names = (0..zip.len()).map(|i| zip.by_index_raw(i).map_err(unreadable).and_then(|e| clean(&e))).collect::<Result<Vec<_>, _>>()?;
    let (root, prefix) = find_tileset(&names)?;

    let mut entries = Vec::with_capacity(names.len());
    for (i, name) in names.iter().enumerate() {
        let Some(rel) = name.as_deref().and_then(|n| n.strip_prefix(prefix.as_str())) else { continue };
        let mut e = zip.by_index_raw(i).map_err(unreadable)?;
        if e.encrypted() {
            return Err(AppError::bad("arsip memakai kata sandi, yang tidak didukung"));
        }
        let mut encoding = match e.compression() {
            zip::CompressionMethod::Stored => Encoding::None,
            zip::CompressionMethod::Deflated => Encoding::Deflate,
            other => {
                return Err(AppError::bad(format!("kompresi {other} di arsip tidak didukung; buat ulang sebagai ZIP biasa (Deflate)")))
            }
        };
        let offset = e.data_start().ok_or_else(broken)?;
        let (stored_size, size, crc32) = (e.compressed_size(), e.size(), e.crc32());
        if offset.checked_add(stored_size).is_none_or(|end| end > len) || (encoding == Encoding::None && stored_size != size) {
            return Err(broken());
        }
        if encoding == Encoding::None && stored_size > 2 {
            let mut magic = [0u8; 2];
            e.read_exact(&mut magic).map_err(|_| broken())?;
            if magic == [0x1f, 0x8b] {
                encoding = Encoding::Gzip;
            }
        }
        entries.push(Entry { path: rel.to_owned(), offset, stored_size, size, crc32, encoding });
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    if entries.windows(2).any(|w| w[0].path == w[1].path) {
        return Err(AppError::bad("arsip berisi dua berkas dengan nama yang sama"));
    }

    let (version, place) = read_tileset(&mut zip, root)?;
    Ok(Archive { entries, version, place })
}

/// The path of an entry with `/` between its parts; `None` for what is not a file of the model.
fn clean<R: Read>(e: &zip::read::ZipFile<'_, R>) -> Result<Option<String>, AppError> {
    let name = e.name().map_err(unreadable)?.replace('\\', "/");
    let name = name.trim_start_matches("./");
    if e.is_dir() || name.ends_with('/') || name.starts_with("__MACOSX/") || name.starts_with('@') {
        return Ok(None);
    }
    if name.starts_with('/') || name.contains('\0') || name.split('/').any(|p| p == ".." || p.is_empty()) {
        return Err(AppError::bad(format!("arsip berisi jalur yang tidak valid: {name}")));
    }
    Ok(Some(name.to_owned()))
}

/// The index of the `tileset.json` nearest to the top, and the folder it is in.
fn find_tileset(names: &[Option<String>]) -> Result<(usize, String), AppError> {
    let mut found: Vec<(usize, usize, &str)> = names
        .iter()
        .enumerate()
        .filter_map(|(i, n)| {
            let folder = n.as_deref()?.strip_suffix(TILESET)?;
            (folder.is_empty() || folder.ends_with('/')).then(|| (folder.matches('/').count(), i, folder))
        })
        .collect();
    found.sort();
    // WebODM packs the textured model and its point cloud side by side.
    if found.iter().any(|f| f.2.ends_with("3d_tiles/model/")) {
        found.retain(|f| !f.2.ends_with("3d_tiles/pointcloud/"));
    }
    match found.as_slice() {
        [] if names.iter().flatten().any(|n| n.starts_with("odm_texturing/") || n.contains("/odm_texturing/")) => Err(AppError::bad(
            "hasil WebODM ini dibuat tanpa 3D Tiles; nyalakan opsi 3d-tiles pada tugasnya, jalankan ulang dari tahap Postprocess, lalu unduh 3D Tiles modelnya",
        )),
        [] => Err(AppError::bad("arsip tidak berisi tileset.json; ekspor model sebagai 3D Tiles, lalu jadikan satu ZIP")),
        [a, b, ..] if a.0 == b.0 => Err(AppError::bad("arsip berisi lebih dari satu model (tileset.json); unggah satu per satu")),
        [a, ..] => Ok((a.1, a.2.to_owned())),
    }
}

#[derive(Deserialize)]
struct Tileset {
    asset: TilesetAsset,
    root: Root,
}

#[derive(Deserialize)]
struct TilesetAsset {
    version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Root {
    transform: Option<Vec<f64>>,
    bounding_volume: Volume,
}

#[derive(Deserialize)]
struct Volume {
    region: Option<Vec<f64>>,
    #[serde(rename = "box")]
    cuboid: Option<Vec<f64>>,
    sphere: Option<Vec<f64>>,
}

fn read_tileset<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, index: usize) -> Result<(String, Place), AppError> {
    let mut json = Vec::new();
    zip.by_index(index).map_err(unreadable)?.take(MAX_TILESET_BYTES + 1).read_to_end(&mut json).map_err(|_| broken())?;
    if json.len() as u64 > MAX_TILESET_BYTES {
        return Err(AppError::bad("tileset.json lebih besar dari 64 MB"));
    }
    let json = json.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&json);
    let t: Tileset = serde_json::from_slice(json).map_err(|e| {
        tracing::debug!("tileset.json: {e}");
        AppError::bad("tileset.json tidak dapat dibaca sebagai 3D Tiles")
    })?;
    Ok((t.asset.version, place(&t.root)?))
}

fn place(root: &Root) -> Result<Place, AppError> {
    let invalid = || AppError::bad("batas model di tileset.json tidak valid");
    let v = &root.bounding_volume;
    if let Some(r) = &v.region {
        // Radians and metres; the transform does not apply to a region.
        let [w, s, e, n, low, high] = r[..] else { return Err(invalid()) };
        let place = Place { bounds: [w, s, e, n].map(f64::to_degrees), heights: [low, high] };
        return valid(place).ok_or_else(invalid);
    }
    let (center, axes) = if let Some(b) = &v.cuboid {
        let [cx, cy, cz, x1, x2, x3, y1, y2, y3, z1, z2, z3] = b[..] else { return Err(invalid()) };
        ([cx, cy, cz], [[x1, x2, x3], [y1, y2, y3], [z1, z2, z3]])
    } else if let Some(s) = &v.sphere {
        let [cx, cy, cz, r] = s[..] else { return Err(invalid()) };
        ([cx, cy, cz], [[r, 0.0, 0.0], [0.0, r, 0.0], [0.0, 0.0, r]])
    } else {
        return Err(invalid());
    };
    let m = match &root.transform {
        None => None,
        Some(m) => Some(<[f64; 16]>::try_from(m.as_slice()).map_err(|_| invalid())?),
    };
    // Column-major, as glTF.
    let to_earth = |p: [f64; 3]| match &m {
        None => p,
        Some(m) => [0, 1, 2].map(|i| m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]),
    };
    let c = to_earth(center);
    if !(6.3e6..6.5e6).contains(&(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt()) {
        return Err(AppError::bad("model tidak punya lokasi di bumi; ekspor ulang 3D Tiles dengan koordinat (georeferensi)"));
    }
    let mut place = Place { bounds: [f64::MAX, f64::MAX, f64::MIN, f64::MIN], heights: [f64::MAX, f64::MIN] };
    for corner in 0..8 {
        let mut p = center;
        for (a, axis) in axes.iter().enumerate() {
            let sign = if corner >> a & 1 == 1 { 1.0 } else { -1.0 };
            for i in 0..3 {
                p[i] += sign * axis[i];
            }
        }
        let [lon, lat, h] = geodetic(to_earth(p));
        place.bounds = [place.bounds[0].min(lon), place.bounds[1].min(lat), place.bounds[2].max(lon), place.bounds[3].max(lat)];
        place.heights = [place.heights[0].min(h), place.heights[1].max(h)];
    }
    valid(place).ok_or_else(invalid)
}

fn valid(p: Place) -> Option<Place> {
    let [w, s, e, n] = p.bounds;
    let ok = (-180.0..=180.0).contains(&w)
        && (-180.0..=180.0).contains(&e)
        && (-90.0..=90.0).contains(&s)
        && (-90.0..=90.0).contains(&n)
        && w <= e
        && s <= n
        && p.heights.iter().all(|h| h.is_finite());
    ok.then_some(p)
}

/// Earth-centered metres to degrees and metres above the WGS84 ellipsoid.
fn geodetic([x, y, z]: [f64; 3]) -> [f64; 3] {
    const A: f64 = 6_378_137.0;
    const F: f64 = 1.0 / 298.257_223_563;
    let e2 = F * (2.0 - F);
    let p = x.hypot(y);
    let mut lat = z.atan2(p * (1.0 - e2));
    for _ in 0..6 {
        let n = A / (1.0 - e2 * lat.sin().powi(2)).sqrt();
        lat = (z + e2 * n * lat.sin()).atan2(p);
    }
    let n = A / (1.0 - e2 * lat.sin().powi(2)).sqrt();
    // Good at the poles too, where p / cos(lat) is not.
    let h = p * lat.cos() + z * lat.sin() - A * A / n;
    [y.atan2(x).to_degrees(), lat.to_degrees(), h]
}

fn unreadable(e: zip::result::ZipError) -> AppError {
    tracing::debug!("zip: {e}");
    broken()
}

fn broken() -> AppError {
    AppError::bad("arsip rusak atau bukan ZIP")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    /// Around Cikarang, 20 to 60 m above the ellipsoid.
    const REGION: &str = r#"{"asset":{"version":"1.1"},"root":{"geometricError":1,"refine":"ADD",
        "boundingVolume":{"region":[1.8703,-0.1102,1.8704,-0.1101,20,60]}}}"#;

    fn archive(files: &[(&str, &[u8], CompressionMethod)]) -> (std::path::PathBuf, Result<Archive, AppError>) {
        let path = std::env::temp_dir().join(format!("geohub-model-{}.zip", uuid::Uuid::new_v4().simple()));
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        for (name, body, method) in files {
            zip.start_file(*name, SimpleFileOptions::default().compression_method(*method)).unwrap();
            zip.write_all(body).unwrap();
        }
        zip.finish().unwrap();
        let res = read(&path);
        (path, res)
    }

    fn message(files: &[(&str, &[u8], CompressionMethod)]) -> String {
        let (path, res) = archive(files);
        std::fs::remove_file(path).unwrap();
        res.unwrap_err().to_string()
    }

    use CompressionMethod::{Deflated, Stored};

    #[test]
    fn lists_the_files_where_they_are() {
        let glb = b"glTF model bytes";
        let (path, res) = archive(&[
            ("kawasan/tileset.json", REGION.as_bytes(), Deflated),
            ("kawasan/data/a.glb", glb, Stored),
            ("kawasan/data/b.b3dm", &[0x1f, 0x8b, 8, 0, 1], Stored),
            ("__MACOSX/kawasan/._tileset.json", b"x", Stored),
            ("catatan.txt", b"x", Stored),
        ]);
        let a = res.unwrap();
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        let got: Vec<_> = a.entries.iter().map(|e| (e.path.as_str(), e.encoding)).collect();
        assert_eq!(got, [("data/a.glb", Encoding::None), ("data/b.b3dm", Encoding::Gzip), ("tileset.json", Encoding::Deflate)]);
        let e = &a.entries[0];
        assert_eq!(&bytes[e.offset as usize..(e.offset + e.stored_size) as usize], glb);
        assert_eq!(a.entries[2].size, REGION.len() as u64);
        assert_eq!(a.version, "1.1");
    }

    #[test]
    fn takes_the_textured_model_of_webodm() {
        let (path, res) = archive(&[
            ("3d_tiles/pointcloud/tileset.json", b"{}", Stored),
            ("3d_tiles/model/tileset.json", REGION.as_bytes(), Stored),
            ("3d_tiles/model/LOD-0/a.b3dm", b"b3dm", Stored),
            ("odm_dem/dsm.tif", b"x", Stored),
        ]);
        std::fs::remove_file(path).unwrap();
        let paths: Vec<_> = res.unwrap().entries.into_iter().map(|e| e.path).collect();
        assert_eq!(paths, ["LOD-0/a.b3dm", "tileset.json"]);
    }

    #[test]
    fn refuses_what_it_cannot_show() {
        assert!(message(&[("odm_texturing/odm_textured_model_geo.glb", b"x", Stored)]).contains("3d-tiles"));
        assert!(message(&[("a.glb", b"x", Stored)]).contains("tileset.json"));
        assert!(message(&[("a/tileset.json", b"{}", Stored), ("b/tileset.json", b"{}", Stored)]).contains("lebih dari satu"));
        assert!(message(&[("tileset.json", b"{}", Stored)]).contains("tidak dapat dibaca"));
        assert!(message(&[("tileset.json", REGION.as_bytes(), Stored), ("a/../../b", b"x", Stored)]).contains("jalur"));
        let local = br#"{"asset":{"version":"1.0"},"root":{"boundingVolume":{"box":[0,0,5,10,0,0,0,10,0,0,0,5]}}}"#;
        assert!(message(&[("tileset.json", local, Stored)]).contains("lokasi"));
    }

    fn placed(volume: &str) -> Place {
        place(&serde_json::from_str(volume).unwrap()).unwrap()
    }

    #[test]
    fn finds_the_place_of_the_model() {
        let p = placed(r#"{"boundingVolume":{"region":[1.8703,-0.1102,1.8704,-0.1101,20,60]}}"#);
        assert!((p.bounds[0] - 107.16).abs() < 0.01 && (p.bounds[3] + 6.31).abs() < 0.01);
        assert_eq!(p.heights, [20.0, 60.0]);

        // On the equator at 90° E, 100 m up: east is -x, north is z, up is y.
        let p = placed(
            r#"{"transform":[-1,0,0,0, 0,0,1,0, 0,1,0,0, 0,6378237,0,1],
                "boundingVolume":{"box":[0,0,0, 50,0,0, 0,50,0, 0,0,20]}}"#,
        );
        let deg = 50.0 / 111_320.0;
        assert!((p.bounds[0] - (90.0 - deg)).abs() < 1e-5 && (p.bounds[2] - (90.0 + deg)).abs() < 1e-5, "{p:?}");
        assert!((p.heights[0] - 80.0).abs() < 0.01 && (p.heights[1] - 120.0).abs() < 0.01, "{p:?}");
    }
}
