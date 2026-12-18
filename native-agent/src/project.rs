mod library;
use crate::{compile, home, scene, MAX_SOURCE};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, time::Duration};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INITIAL: &str = include_str!("../../examples/assembly.json");

fn open() -> Result<Connection> {
    let dir = home()?;
    fs::create_dir_all(&dir)?;
    let db = Connection::open(dir.join("studio.sqlite"))?;
    db.busy_timeout(Duration::from_secs(5))?;
    // Existing projects only acquire a write lock for the conditional commit.
    if db.table_exists(None, "revisions")?
        && db.query_row("SELECT EXISTS(SELECT 1 FROM revisions)", [], |r| {
            r.get::<_, bool>(0)
        })?
    {
        return Ok(db);
    }
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS revisions(
        revision INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP,
        label TEXT NOT NULL, scene TEXT NOT NULL
    )",
    )?;
    db.execute("INSERT OR IGNORE INTO revisions(revision,label,scene) SELECT 1,'Initial scene',? WHERE NOT EXISTS(SELECT 1 FROM revisions)",[INITIAL])?;
    Ok(db)
}
fn read(db: &Connection, rev: Option<i64>) -> Result<(i64, String)> {
    let row = if let Some(id) = rev {
        db.query_row(
            "SELECT revision,scene FROM revisions WHERE revision=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    } else {
        db.query_row(
            "SELECT revision,scene FROM revisions ORDER BY revision DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    };
    row.optional()?.ok_or_else(|| "Unknown revision".into())
}

// Resolve copies against the original revision, independent of patch order.
// Store only ordinary material and asset IDs in the resulting scene.
fn copy_references(scene: &mut Value, changes: &Value, field: &str, group: &str) -> Result<()> {
    let Some(parts) = changes.get("parts").and_then(Value::as_object) else {
        return Ok(());
    };
    let mut copies = serde_json::Map::new();
    let mut budget = MAX_SOURCE;
    for (part, patch) in parts {
        let Some(fields) = patch.get(field).and_then(Value::as_object) else {
            continue;
        };
        let name = fields
            .get("copyAs")
            .and_then(Value::as_str)
            .filter(|name| scene::valid_name(name))
            .ok_or_else(|| format!("Expected a valid copyAs ID for {field}"))?;
        if scene[group].get(name).is_some()
            || copies.contains_key(name)
            || changes[group].get(name).is_some()
        {
            return Err(format!("Duplicate or conflicting {group} ID {name}").into());
        }
        let original = &scene["parts"][part];
        if field == "asset"
            && (original["shape"] != "procedural"
                || patch.get("shape").is_some_and(|s| s != "procedural"))
        {
            return Err("Shape copies require an existing procedural part".into());
        }
        let source = original[field]
            .as_str()
            .and_then(|id| scene[group].get(id))
            .and_then(Value::as_object)
            .ok_or_else(|| format!("No source {field} on part {part}"))?;
        if group == "shapes"
            && fields
                .get("kind")
                .is_some_and(|v| Some(v) != source.get("kind"))
        {
            return Err("Cannot change kind while copying a shape".into());
        }
        let mut copy = serde_json::Map::new();
        for (key, v) in source {
            copy.insert(key.clone(), fields.get(key).unwrap_or(v).clone());
        }
        for (key, v) in fields {
            if key != "copyAs" && !source.contains_key(key) {
                copy.insert(key.clone(), v.clone());
            }
        }
        // A small request can reference the same dense profile many times.
        budget = budget
            .checked_sub(serde_json::to_vec(&copy)?.len())
            .ok_or("Copies exceed scene size limit")?;
        copies.insert(name.to_owned(), Value::Object(copy));
    }
    if !copies.is_empty() {
        scene[group]
            .as_object_mut()
            .ok_or("Missing reference group")?
            .append(&mut copies);
    }
    Ok(())
}

fn child_pointer(path: &str, key: &str) -> String {
    let token = key.replace('~', "~0").replace('/', "~1");
    format!("{path}/{token}")
}

// Never emit a partial report. Named entries are identified by path so
// adding a dense mesh cannot inflate a comparison by its serialized size.
#[derive(Default)]
struct Differences<const LIMIT: usize> {
    fields: serde_json::Map<String, Value>,
    added: Vec<String>,
    removed: Vec<String>,
}

impl<const LIMIT: usize> Differences<LIMIT> {
    fn check(&self, path: &str) -> Option<()> {
        (path.len() <= 240 && self.fields.len() + self.added.len() + self.removed.len() < LIMIT)
            .then_some(())
    }
    fn visit(&mut self, a: &Value, b: &Value, path: &str, definitions: &[String]) -> Option<()> {
        if a == b {
            return Some(());
        }
        if path.len() > 240 {
            return None;
        }
        match (a, b) {
            (Value::Object(x), Value::Object(y)) => {
                for (key, old) in x {
                    match y.get(key) {
                        Some(new) if old == new => (),
                        Some(new) => {
                            self.visit(old, new, &child_pointer(path, key), definitions)?
                        }
                        None => {
                            let pointer = child_pointer(path, key);
                            self.check(&pointer)?;
                            self.removed.push(pointer);
                        }
                    }
                }
                for key in y.keys().filter(|k| !x.contains_key(*k)) {
                    let pointer = child_pointer(path, key);
                    if !definitions.contains(&pointer) {
                        self.check(&pointer)?;
                        self.added.push(pointer);
                    }
                }
            }
            (Value::Array(x), Value::Array(y)) if x.len() == y.len() => {
                for (i, (old, new)) in x.iter().zip(y).enumerate() {
                    if old != new {
                        self.visit(old, new, &format!("{path}/{i}"), definitions)?;
                    }
                }
            }
            _ => {
                self.check(path)?;
                if [a, b].iter().any(|v| {
                    v.is_array() || v.is_object() || v.as_str().is_some_and(|s| s.len() > 80)
                }) {
                    return None;
                }
                self.fields.insert(path.into(), json!([a, b]));
            }
        }
        Some(())
    }
}

fn scalar_diff(before: &Value, after: &Value) -> Option<Value> {
    let mut diff = Differences::<8>::default();
    diff.visit(before, after, "", &[])?;
    (diff.added.is_empty() && diff.removed.is_empty()).then_some(Value::Object(diff.fields))
}

// If scalar detail overflows, give agents a complete set of changed top-level
// pointers. Never emit a truncated set that could hide an affected section.
fn changed_roots(before: &Value, after: &Value) -> Option<Vec<String>> {
    let (old, new) = (before.as_object()?, after.as_object()?);
    let mut roots = Vec::new();
    for key in old
        .keys()
        .chain(new.keys().filter(|key| !old.contains_key(*key)))
    {
        if old.get(key) == new.get(key) {
            continue;
        }
        if roots.len() == 16 || key.len() > 80 {
            return None;
        }
        roots.push(child_pointer("", key));
    }
    roots.sort_unstable();
    Some(roots)
}

// Compare saved snapshots without needing the command that created them.
// Account for newly linked definitions separately, relative to the old link.
// Remaining differences must fit in a complete bounded scalar report.
fn source_diff(before: &Value, after: &Value) -> Value {
    fn summarize(before: &Value, after: &Value) -> Option<Value> {
        let mut definitions = Vec::new();
        let mut additions = Vec::new();
        if let Some(parts) = after["parts"].as_object() {
            for (id, part) in parts {
                for (field, group) in [("asset", "shapes"), ("material", "materials")] {
                    let Some(to) = part[field].as_str() else {
                        continue;
                    };
                    let Some(from) = before["parts"][id][field].as_str() else {
                        continue;
                    };
                    if from == to || before[group].get(to).is_some() {
                        continue;
                    }
                    if definitions.len() >= 8
                        || [id.as_str(), from, to].iter().any(|v| v.len() > 80)
                    {
                        return None;
                    }
                    let old = before[group].get(from)?;
                    let new = after[group].get(to)?;
                    let fields = scalar_diff(old, new)?;
                    definitions
                        .push(json!({"part":id,"field":field,"from":from,"to":to,"fields":fields}));
                    additions.push(child_pointer(&format!("/{group}"), to));
                }
            }
        }
        let mut diff = Differences::<32>::default();
        diff.visit(before, after, "", &additions)?;
        let count = diff.fields.len() + diff.added.len() + diff.removed.len();
        let mut report = json!({"complete":true,"fields":diff.fields,"newDefinitions":definitions});
        if !diff.added.is_empty() {
            report["added"] = json!(diff.added)
        }
        if !diff.removed.is_empty() {
            report["removed"] = json!(diff.removed)
        }
        // Preserve existing reports. Only expand compact comparisons, and
        // account for JSON escaping and all definition metadata in the budget.
        if count > 8 && serde_json::to_vec(&report).ok()?.len() > 1024 {
            return None;
        }
        Some(report)
    }
    summarize(before, after).unwrap_or_else(|| {
        let mut report = json!({"complete":false});
        if let Some(roots) = changed_roots(before, after) {
            report["changedRoots"] = json!(roots);
        }
        report
    })
}

// Independently reconstruct the allowed differences from the saved base.
// Issue a receipt only when the full normalized candidate matches that result.
fn copy_report(
    mut base: Value,
    candidate: &Value,
    parts: &serde_json::Map<String, Value>,
) -> Option<Value> {
    let mut report = vec![];
    for (id, patch) in parts {
        for (field, group) in [("asset", "shapes"), ("material", "materials")] {
            let Some(fields) = patch[field].as_object() else {
                continue;
            };
            let name = fields.get("copyAs")?.as_str()?;
            let from = base["parts"][id][field].as_str()?.to_owned();
            let mut expected = base[group][&from].clone();
            let mut changed = json!({});
            for (key, value) in fields {
                if key == "copyAs" || expected.get(key) == Some(value) {
                    continue;
                }
                // Limit the receipt even when an override replaces a large array.
                changed[key] = if value.is_number()
                    || value.is_boolean()
                    || value.as_str().is_some_and(|s| s.len() <= 80)
                {
                    value.clone()
                } else {
                    json!({"replaced":true})
                };
                expected[key] = value.clone();
            }
            base[group][name] = expected;
            base["parts"][id][field] = json!(name);
            report.push(json!({"part":id,"field":field,"from":from,"to":name,"overrides":changed}));
        }
    }
    (!report.is_empty() && base == *candidate).then(|| Value::Array(report))
}

// Translate flat authoring keys into the same merge used by ordinary edits.
// No inferred records, array indices or changes to replacement semantics.
fn expand_dotted(scene: &Value, changes: &Value) -> Result<Option<Value>> {
    let fields = changes.as_object().ok_or("Expected changes object")?;
    if !fields.keys().any(|k| k.contains('.')) {
        return Ok(None);
    }
    let mut expanded = json!({});
    for (path, value) in fields {
        let Some((group, tail)) = path.split_once('.') else {
            if path == "set" {
                return Err("Use nested changes with set".into());
            }
            expanded[path] = value.clone();
            continue;
        };
        if fields.contains_key(group) {
            return Err(format!("Use either dotted or nested changes for {group}").into());
        }
        let invalid = || format!("Expected an existing editable field at {path}");
        let (record, target, field) = match group {
            "camera" | "parameters" | "environment" => (&scene[group], &mut expanded[group], tail),
            "parts" | "materials" | "lights" | "shapes" | "instances" => {
                let (id, field) = tail.rsplit_once('.').ok_or_else(invalid)?;
                if group == "shapes" && field == "kind" {
                    return Err("Replace the full shape to change kind".into());
                }
                (&scene[group][id], &mut expanded[group][id], field)
            }
            _ => return Err(invalid().into()),
        };
        let old = record.get(field).ok_or_else(invalid)?;
        if old.is_object() || value.is_object() || value.is_null() {
            return Err(invalid().into());
        }
        target[field] = value.clone();
    }
    Ok(Some(expanded))
}

pub(crate) fn patch(mut scene: Value, changes: &Value) -> Result<Value> {
    let expanded = expand_dotted(&scene, changes)?;
    let changes = expanded.as_ref().unwrap_or(changes);
    copy_references(&mut scene, changes, "material", "materials")?;
    copy_references(&mut scene, changes, "asset", "shapes")?;
    for (key, value) in changes.as_object().ok_or("Expected changes object")? {
        match key.as_str() {
            "set" => continue,
            "physics" | "animation" | "game" if value.is_null() => {
                scene.as_object_mut().ok_or("Expected object")?.remove(key);
            }
            "physics" | "animation" | "game" | "name" | "exposure" => scene[key] = value.clone(),
            "parameters" | "shapes" | "environment" | "assets" | "camera" | "parts"
            | "materials" | "lights" | "prefabs" | "instances" => {
                if matches!(
                    key.as_str(),
                    "parts" | "shapes" | "assets" | "environment" | "prefabs" | "instances"
                ) && scene.get(key).is_none()
                {
                    scene
                        .as_object_mut()
                        .ok_or("Expected scene object")?
                        .insert(key.clone(), json!({}));
                }
                let entries = scene[key].as_object_mut().ok_or("Missing assembly field")?;
                for (name, item) in value.as_object().ok_or("Expected patch object")? {
                    if matches!(key.as_str(), "parts" | "instances" | "prefabs") && item.is_null() {
                        entries.remove(name);
                    } else if matches!(
                        key.as_str(),
                        "parameters" | "camera" | "assets" | "environment" | "prefabs"
                    ) || (key == "shapes" && item.get("kind").is_some())
                    {
                        entries.insert(name.clone(), item.clone());
                    } else {
                        let fields = item.as_object().ok_or("Expected named fields")?;
                        let target = entries.entry(name).or_insert_with(|| json!({}));
                        target
                            .as_object_mut()
                            .ok_or("Expected object")?
                            .extend(fields.clone());
                        if key == "parts" {
                            for field in ["material", "asset"] {
                                if item[field].is_object() {
                                    target[field] = item[field]["copyAs"].clone();
                                }
                            }
                        }
                    }
                }
            }
            _ => return Err(format!("Unsupported patch field {key}").into()),
        }
    }
    // Resolve against the merged, private candidate. Numeric leaves cannot
    // overlap or change the interpretation of any subsequent path.
    if let Some(set) = changes.get("set") {
        let updates = set
            .as_object()
            .filter(|o| (1..=32).contains(&o.len()))
            .ok_or("Expected set with 1 to 32 numeric scene updates")?;
        for (path, value) in updates {
            if !valid_pointer(path)
                || matches!(path.split('/').nth(1), Some("version" | "generator"))
            {
                return Err("Expected a writable scene JSON pointer in set".into());
            }
            let target = scene
                .pointer_mut(path)
                .filter(|v| v.is_number() && value.is_number())
                .ok_or_else(|| {
                    format!("Expected existing numeric field and numeric replacement at {path}")
                })?;
            *target = value.clone();
        }
    }
    Ok(scene)
}

fn valid_pointer(path: &str) -> bool {
    path.starts_with('/')
        && path.encode_utf16().count() <= 240
        && path.split('~').skip(1).all(|s| s.starts_with(['0', '1']))
}

// Copy disjoint paths between private snapshots. Reading each value once
// avoids duplicating large meshes and keeps field order irrelevant.
fn transfer(mut from: Value, mut into: Value, paths: &Value) -> Result<Value> {
    let paths = serde_json::from_value::<Vec<String>>(paths.clone())?;
    if !(1..=32).contains(&paths.len()) {
        return Err("Expected 1 to 32 restore pointers".into());
    }
    for path in &paths {
        if !valid_pointer(path) || matches!(path.split('/').nth(1), Some("version" | "generator")) {
            return Err(format!("Invalid restore pointer {path}").into());
        }
        if paths.iter().filter(|p| *p == path).count() > 1
            || paths.iter().any(|p| {
                path.strip_prefix(p)
                    .is_some_and(|tail| tail.starts_with('/'))
            })
        {
            return Err("Restore pointers must be unique and non-overlapping".into());
        }
    }
    for path in &paths {
        let value = from
            .pointer_mut(path)
            .ok_or_else(|| format!("Missing restore source {path}"))?
            .take();
        if let Some(target) = into.pointer_mut(path) {
            *target = value;
        } else {
            let (parent, key) = path.rsplit_once('/').ok_or("Expected JSON pointer")?;
            let fields = into
                .pointer_mut(parent)
                .and_then(Value::as_object_mut)
                .ok_or_else(|| format!("Missing restore destination {path}"))?;
            fields.insert(key.replace("~1", "/").replace("~0", "~"), value);
        }
    }
    Ok(into)
}

fn pointers(args: &Value) -> Result<Option<Vec<String>>> {
    let Some(value) = args.get("select") else {
        return Ok(None);
    };
    let paths = serde_json::from_value::<Vec<String>>(value.clone())?;
    if paths.len() > 32 || paths.iter().any(|p| !valid_pointer(p)) {
        return Err("Expected select with up to 32 JSON pointers like /parts/arm (240 characters each, escape ~ and / as ~0 and ~1), or [] for metadata only".into());
    }
    Ok(Some(paths))
}
fn response(mut result: Value, scene: Value, select: Option<Vec<String>>) -> Value {
    if let Some(paths) = select {
        result["fields"] = selected_fields(&scene, paths);
    } else {
        result["scene"] = scene;
    }
    result
}

fn selected_fields(scene: &Value, paths: Vec<String>) -> Value {
    let mut fields = json!({});
    for path in paths {
        fields[&path] = match scene.pointer(&path) {
            None => json!({"missing":true}),
            Some(v) => {
                let bytes = v.to_string();
                if bytes.len() > 512 {
                    json!({"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(bytes.as_bytes()))})
                } else {
                    json!({"value":v})
                }
            }
        }
    }
    fields
}

// Return a bounded selection of numeric controls in the same form accepted
// by changes.set. Do not traverse dense buffers or expand procedural meshes.
fn shape_controls(out: &mut Value, asset: &str, shape: &Value) {
    let Some(fields) = shape.as_object() else {
        return;
    };
    let root = format!("/shapes/{asset}");
    let mut add = |path: String, v: &Value| {
        if out["controls"]
            .as_object()
            .is_some_and(|fields| fields.len() >= 32)
        {
            out["moreControls"] = json!(true);
            return false;
        }
        out["controls"][path] = v.clone();
        true
    };
    for (key, value) in fields {
        if value.is_number() && !add(format!("{root}/{key}"), value) {
            return;
        }
    }
    if let Some(rows) = shape["sections"].as_array() {
        for (i, row) in rows.iter().enumerate() {
            if row["z"].is_number() && !add(format!("{root}/sections/{i}/z"), &row["z"]) {
                return;
            }
        }
    }
}

// Search authored records directly. Expanding procedural geometry would expose
// generated IDs that agents cannot patch and make lookup depend on tessellation.
fn find_source(mut out: Value, scene: &Value, query: &Value, offset: usize) -> Result<Value> {
    let query = query
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= 80)
        .ok_or("Expected 1–80 characters for find")?
        .trim()
        .to_lowercase();
    let mut uses = std::collections::HashMap::<&str, usize>::new();
    out["parts"] = json!({});
    out["materials"] = json!({});
    let mut total = 0;
    let mut shape_uses = std::collections::HashMap::<&str, usize>::new();
    let mut seen = std::collections::BTreeSet::new();
    for group in ["parts", "materials", "instances"] {
        let Some(records) = scene[group].as_object() else {
            continue;
        };
        for (key, record) in records {
            if group == "parts" {
                if let Some(m) = record["material"].as_str() {
                    *uses.entry(m).or_default() += 1;
                }
            }
            let linked = (group == "parts" && record["shape"] == "procedural")
                .then(|| record["asset"].as_str())
                .flatten()
                .and_then(|id| scene["shapes"].get(id).map(|shape| (id, shape)));
            if let Some((id, _)) = linked {
                *shape_uses.entry(id).or_default() += 1;
            }
            if !key.to_lowercase().contains(&query)
                && !linked.is_some_and(|(_, shape)| {
                    shape["kind"]
                        .as_str()
                        .is_some_and(|kind| kind.to_lowercase().contains(&query))
                })
                && !["shape", "material", "kind", "color", "prefab", "asset"]
                    .iter()
                    .filter_map(|field| record[*field].as_str())
                    .any(|s| s.to_lowercase().contains(&query))
            {
                continue;
            }
            total += 1;
            if total <= offset || total - offset > 12 {
                continue;
            }
            if group == "parts" {
                let mut part = json!({});
                for field in ["shape", "material", "parent", "asset"] {
                    if let Some(value) = record.get(field) {
                        part[field] = value.clone();
                    }
                }
                if let Some((asset, shape)) = linked {
                    part["kind"] = shape["kind"].clone();
                    if seen.insert(asset) {
                        shape_controls(&mut out, asset, shape);
                    }
                }
                out["parts"][key] = part;
                if let Some(m) = record["material"].as_str() {
                    out["materials"][m] = Value::Null;
                }
            } else if group == "instances" {
                // Return the authored placement, without expanding every descendant.
                let mut placement = json!({});
                for field in ["prefab", "position", "rotation"] {
                    if let Some(value) = record.get(field) {
                        placement[field] = value.clone();
                    }
                }
                out["instances"][key] = placement;
            } else {
                out["materials"][key] = Value::Null;
            }
        }
    }
    for asset in seen {
        out["shapePartCounts"][asset] = json!(shape_uses[asset]);
    }
    for (key, summary) in out["materials"].as_object_mut().unwrap() {
        let m = &scene["materials"][key.as_str()];
        *summary = json!({"partCount":uses.get(key.as_str()).copied().unwrap_or_default()});
        for field in [
            "kind",
            "color",
            "roughness",
            "ior",
            "dispersion",
            "attenuationDistance",
            "grain",
        ] {
            if let Some(value) = m.get(field) {
                summary[field] = value.clone();
            }
        }
    }
    out["total"] = json!(total);
    if total.saturating_sub(offset) > 12 {
        out["next"] = json!(offset + 12);
    }
    Ok(out)
}

fn number(args: &Value, key: &str) -> Result<Option<i64>> {
    args.get(key)
        .map(|n| {
            n.as_i64()
                .filter(|v| (1..=9007199254740991).contains(v))
                .ok_or_else(|| format!("Invalid {key}").into())
        })
        .transpose()
}

#[cfg(feature = "desktop")]
pub(crate) fn revision_scene(revision: i64) -> Result<Value> {
    let (_, source) = read(&open()?, Some(revision))?;
    Ok(serde_json::from_str(&source)?)
}

fn preview(mut scene: Value, args: &Value) -> Result<Value> {
    if let Some(changes) = args.get("changes") {
        scene = patch(scene, changes)?;
    }
    scene::normalize(&mut scene)?;
    Ok(scene)
}

fn pose(name: &str, scene: &mut Value, args: &Value) -> Result<Option<Value>> {
    let replay = if let Some(recording) = args.get("replay") {
        if ["time", "motion", "freeze"]
            .iter()
            .any(|key| args.get(key).is_some())
        {
            return Err("Replay cannot be combined with time, motion or freeze".into());
        }
        Some(scene::physics::replay::freeze(scene, recording)?)
    } else {
        if name == "sample" && args.get("time").is_none() {
            return Err("Expected time or replay".into());
        }
        if !matches!(name, "export_glb" | "export_cad" | "surface_contact")
            || args.get("time").is_some()
        {
            scene::sample(scene, args)?;
        }
        None
    };
    Ok(replay)
}

// A pick can import disjoint authored fields from another verified review.
// A composite has no reviewed pixels of its own and must always be retraced.
fn combine_reviews(
    db: &Connection,
    base: i64,
    reference: &Value,
) -> Result<(Value, scene::render::Preview)> {
    let id = reference["renderId"].as_str().ok_or("Expected render ID")?;
    let take = reference.get("take");
    if reference.as_object().unwrap().len() != 1 + usize::from(take.is_some()) {
        return Err("Expected renderId and optional take".into());
    }
    let mut primary = scene::render::Preview::load(base, id)?;
    let mut authored = reviewed_source(db, base, &mut primary)?;
    if let Some(take) = take {
        let donor_id = take["renderId"].as_str().ok_or("Expected take.renderId")?;
        if take.as_object().unwrap().len() != 2 || !take["only"].is_array() {
            return Err("Expected take:{renderId,only:[paths]}".into());
        }
        let mut donor = scene::render::Preview::load(base, donor_id)?;
        let source = reviewed_source(db, base, &mut donor)?;
        authored = transfer(source, authored, &take["only"])?;
        if take["only"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "/exposure")
        {
            // An explicit exposure transfer supersedes any metering override.
            if let Some(recipe) = primary.recipe.as_mut().and_then(Value::as_object_mut) {
                recipe.shift_remove("exposure");
            }
        }
    }
    Ok((authored, primary))
}

fn reviewed_source(db: &Connection, base: i64, pick: &mut scene::render::Preview) -> Result<Value> {
    if let Some(recipe) = &pick.recipe {
        let original = serde_json::from_str(&read(db, Some(base))?.1)?;
        let mut authored = preview(original, recipe)?;
        if let Some(options) = recipe.get("ground") {
            scene::ground::apply(&mut authored, options)?;
        }
        if let Some(pass) = recipe.get("variant") {
            authored = patch(authored, pass)?;
        }
        // Keep the tracks and initial game state. Only the sampled frame goes into the GLB.
        let mut sampled = authored.clone();
        pose("render", &mut sampled, recipe)?;
        if let Some(ev) = recipe.get("exposure") {
            sampled["exposure"] = ev.clone();
        }
        if sampled != pick.scene {
            return Err("Preview no longer reproduces the reviewed frame".into());
        }
        Ok(authored)
    } else {
        Ok(pick.scene.take())
    }
}

const CONFLICT: &str = "Revision conflict. Inspect the latest revision before editing.";

// File generation happens before the short write transaction. A save becomes
// visible to gallery readers together with its exact revision, even if another
// process prepared files against the same base.
enum Delivery<'a> {
    Image(&'a Value),
    #[cfg(feature = "web-export")]
    Game(&'a Value),
}

fn resolve_inputs(db: &Connection, revision: i64, args: &Value, field: &str) -> Result<Value> {
    if db.table_exists(None, "revision_wins")? {
        let inputs: Option<String> = db
            .query_row(
                "SELECT inputs FROM revision_wins WHERE revision=?",
                [revision],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(inputs) = inputs {
            let mut resolved = args.clone();
            resolved[field] = serde_json::from_str(&inputs)?;
            return Ok(resolved);
        }
    }
    Err(format!("Revision {revision} has no verified win. Supply {field} as an array.").into())
}

// Only inherit output settings. Scene data, changes and the destination revision
// always come from the new command. Never follow a chain of references.
fn render_request(db: &Connection, args: &Value, save: bool) -> Result<Option<Value>> {
    // Expand before inheriting settings so verification, preview promotion
    // and persisted manifests all see the same concrete sampling options.
    let expanded;
    let args = if let Some(preview) = args.get("preview") {
        let mut options = match preview.as_bool() {
            Some(true) => {
                json!({"width":320,"height":240,"samples":16,"sampler":"paired","denoise":"smooth"})
            }
            Some(false) => json!({}),
            None => return Err("Invalid render option preview".into()),
        };
        for (key, value) in args.as_object().unwrap() {
            if key != "preview" {
                options[key] = value.clone();
            }
        }
        if options.get("settingsFrom").is_none() {
            return Ok(Some(if save {
                scene::render::delivery_options(&options)?
            } else {
                options
            }));
        }
        expanded = options;
        &expanded
    } else {
        args
    };
    let Some(id) = number(args, "settingsFrom")? else {
        return Ok(None);
    };
    let stored: Option<String> = if db.table_exists(None, "revision_render_settings")? {
        db.query_row(
            "SELECT request FROM revision_render_settings WHERE revision=?",
            [id],
            |row| row.get(0),
        )
        .optional()?
    } else {
        None
    };
    let mut request: Value = serde_json::from_str(
        &stored.ok_or_else(|| format!("No saved render settings at revision {id}"))?,
    )?;
    let fields = request
        .as_object_mut()
        .ok_or("Invalid saved render settings")?;
    fields.shift_remove("bundle");
    // A promoted preview may have pinned its metered exposure and frozen pose.
    // These are private renderer fields, never user delivery overrides.
    let exposure = fields.shift_remove("exposure");
    let freeze = fields.shift_remove("freeze");
    if fields.contains_key("settingsFrom") {
        return Err("Recursive render settings".into());
    }
    if args.get("replay").is_some() {
        for key in ["time", "motion"] {
            fields.shift_remove(key);
        }
    } else if args.get("time").is_some() || args.get("motion").is_some() {
        fields.shift_remove("replay");
    }
    for (key, value) in args.as_object().unwrap() {
        if key != "settingsFrom"
            && (save || !matches!(key.as_str(), "revision" | "changes" | "inline" | "bundle"))
        {
            fields.insert(key.clone(), value.clone());
        }
    }
    if !save && args.get("bundle").is_some_and(|b| b != true) {
        return Err("settingsFrom requires a bundle".into());
    }
    request = scene::render::delivery_options(&request)?;
    if let Some(ev) = exposure {
        request["exposure"] = ev;
    }
    if args.get("replay").is_none() && args.get("time").is_none() {
        if let Some(value) = freeze {
            request["freeze"] = value;
        }
    }
    if !save {
        if let Some(inline) = args.get("inline") {
            request["inline"] = inline.clone();
        }
    }
    Ok(Some(request))
}

fn commit(
    db: &Connection,
    base: i64,
    label: &str,
    source: &str,
    delivery: Option<Delivery<'_>>,
) -> Result<i64> {
    let tx = db.unchecked_transaction()?;
    let changes=tx.execute(
        "INSERT INTO revisions(label,scene) SELECT ?,? WHERE (SELECT max(revision) FROM revisions)=?",
        params![label,source,base],
    )?;
    if changes == 0 {
        return Err(CONFLICT.into());
    }
    let id = tx.last_insert_rowid();
    #[cfg(feature = "web-export")]
    if let Some(Delivery::Game(inputs)) = delivery {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS revision_wins(revision INTEGER PRIMARY KEY, inputs TEXT NOT NULL)")?;
        tx.execute(
            "INSERT INTO revision_wins VALUES(?,?)",
            params![id, inputs.to_string()],
        )?;
    }
    if let Some(Delivery::Image(receipt)) = delivery {
        if receipt["revision"] != id {
            return Err(CONFLICT.into());
        }
        tx.execute_batch("CREATE TABLE IF NOT EXISTS revision_render_settings(revision INTEGER PRIMARY KEY, request TEXT NOT NULL)")?;
        let request = receipt.get("_request").ok_or("Missing delivery request")?;
        tx.execute(
            "INSERT INTO revision_render_settings VALUES(?,?)",
            params![id, request.to_string()],
        )?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS revision_deliveries(revision INTEGER PRIMARY KEY, render_id TEXT NOT NULL)")?;
        tx.execute(
            "INSERT INTO revision_deliveries VALUES(?,?)",
            params![id, receipt["renderId"].as_str().ok_or("Missing render ID")?],
        )?;
    }
    tx.commit()?;
    Ok(id)
}

fn inspect(args: &Value, rev: Option<i64>, select: Option<Vec<String>>) -> Result<Value> {
    let offset = args
        .get("offset")
        .map(|v| {
            v.as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or("Invalid offset")
        })
        .transpose()?
        .unwrap_or_default();
    if args.get("library").is_some() && args.get("revision").is_some() {
        return Err("Choose library or revision".into());
    }
    let prior = number(args, "compareTo")?;
    if prior.is_some() && args.get("library").is_some() {
        return Err("compareTo requires saved revisions".into());
    }
    if args["library"] == true {
        if select.is_some() || args.get("find").is_some() {
            return Err("List projects with library:true and optional offset only".into());
        }
        return library::list(offset);
    }
    if args.get("offset").is_some() && args.get("find").is_none() {
        return Err("offset requires find".into());
    }

    let query = args.get("find");
    let (meta, scene, counts) = if let Some(key) = args.get("library") {
        let (value, sha) = library::load(key)?;
        let counts = scene::counts(&value.to_string())?;
        (json!({"library":key,"sha256":sha}), value, Some(Ok(counts)))
    } else {
        let db = open()?;
        let (id, source) = read(&db, rev)?;
        let scene = serde_json::from_str(&source)?;
        let mut meta = json!({"revision":id});
        if let Some(prior) = prior {
            if prior >= id {
                return Err("compareTo must be an earlier revision".into());
            }
            let previous = serde_json::from_str(&read(&db, Some(prior))?.1)?;
            meta["compareTo"] = json!(prior);
            meta["sceneDiff"] = source_diff(&previous, &scene);
            if query.is_none() {
                return Ok(response(meta, scene, Some(select.unwrap_or_default())));
            }
        }
        (meta, scene, query.is_none().then(|| scene::counts(&source)))
    };
    if let Some(query) = query {
        let mut result = find_source(meta, &scene, query, offset)?;
        if let Some(paths) = select {
            result["fields"] = selected_fields(&scene, paths);
        }
        return Ok(result);
    }
    let mut result = response(meta, scene, select);
    match counts.unwrap() {
        Ok((objects, triangles)) => {
            result["objects"] = json!(objects);
            result["triangles"] = json!(triangles);
        }
        Err(e) => result["unsupported"] = json!(e),
    }
    Ok(result)
}

pub fn run(name: &str, args: &Value) -> Result<Value> {
    let rev = number(args, "revision")?;
    if matches!(name, "replay_game" | "export_game" | "time_action") {
        let field = if name == "export_game" {
            "winningInputs"
        } else {
            "inputs"
        };
        let (source, resolved) = match (rev, args.get("scene")) {
            (Some(id), None) => {
                let db = open()?;
                let source = serde_json::from_str(&read(&db, Some(id))?.1)?;
                let resolved = if args[field] == "base" {
                    Some(resolve_inputs(&db, id, args, field)?)
                } else {
                    None
                };
                (source, resolved)
            }
            (None, Some(scene)) if scene.is_object() => {
                if args[field] == "base" {
                    return Err("Saved controls require a revision".into());
                }
                (scene.clone(), None)
            }
            _ => return Err("Provide exactly one scene or revision".into()),
        };
        let args = resolved.as_ref().unwrap_or(args);
        let source = preview(source, args)?;
        let mut result = match name {
            "time_action" => scene::physics::replay::timing::search(source, args)?,
            #[cfg(feature = "web-export")]
            "export_game" => scene::physics::replay::package::export(source, args, |_, _| Ok(()))?,
            _ => scene::physics::replay::play(source, args)?,
        };
        if let Some(id) = rev {
            result["revision"] = json!(id);
            if resolved.is_some() {
                result["inputsRevision"] = json!(id);
            }
        }
        return Ok(result);
    }
    if args.get("find").is_some() && name != "inspect" {
        return Err("Use find only with inspect".into());
    }
    let select = pointers(args)?;
    if name == "inspect" {
        return inspect(args, rev, select);
    }
    let db = open()?;
    if name == "renders" {
        let (id, source) = read(&db, rev)?;
        let include = args
            .get("includeScene")
            .map(|v| v.as_bool().ok_or("Expected boolean includeScene"))
            .transpose()?
            .unwrap_or(false);
        let committed = |id: i64| -> Result<Option<String>> {
            Ok(if db.table_exists(None, "revision_deliveries")? {
                db.query_row(
                    "SELECT render_id FROM revision_deliveries WHERE revision=?",
                    [id],
                    |row| row.get(0),
                )
                .optional()?
            } else {
                None
            })
        };
        if let Some(prior) = number(args, "compareTo")? {
            if include || prior >= id {
                return Err("Specify an earlier compareTo revision and omit includeScene".into());
            }
            let delivery = |rev| {
                committed(rev)?.ok_or_else(|| {
                    Box::<dyn std::error::Error>::from(format!("No saved still at revision {rev}"))
                })
            };
            let samples = number(args, "detailSamples")?;
            if samples.is_some_and(|s| s > 128) {
                return Err("Expected 1 to 128 detail samples".into());
            }
            let before: Value = serde_json::from_str(&read(&db, Some(prior))?.1)?;
            let after: Value = serde_json::from_str(&source)?;
            let diff = source_diff(&before, &after);
            let mut result = scene::render::compare(
                (prior, delivery(prior)?),
                (id, delivery(id)?),
                samples,
                args.get("layout")
                    .unwrap_or(&json!("detail"))
                    .as_str()
                    .ok_or("Invalid comparison layout")?,
                |request| {
                    let mut scenes = [before, after];
                    for scene in &mut scenes {
                        pose("render", scene, request)?;
                    }
                    Ok(scenes)
                },
            )?;
            result["sceneDiff"] = diff;
            return Ok(result);
        }
        if args.get("detailSamples").is_some() || args.get("layout").is_some() {
            return Err("detailSamples and layout require compareTo".into());
        }
        return scene::render::list(id, include, committed(id)?.as_deref());
    }
    if matches!(
        name,
        "simulate" | "sample" | "render" | "export_glb" | "export_cad" | "surface_contact"
    ) {
        let (id, source) = read(&db, rev)?;
        let mut scene = preview(serde_json::from_str(&source)?, args)?;
        if name == "simulate" {
            let steps = number(args, "steps")?.ok_or("Missing steps")?;
            let stride = number(args, "stride")?.unwrap_or(steps);
            return Ok(scene::physics::simulate(
                id,
                &scene,
                steps as u64,
                stride as u64,
                scene::physics::control::recording(args)?,
                Some(args),
            )?);
        }
        let inherited = if name == "render" {
            render_request(&db, args, false)?
        } else {
            None
        };
        let args = inherited.as_ref().unwrap_or(args);
        // Ground the temporary source before serialization, so reopening needs no
        // second translation. Keep the named floor in the render and editable file.
        let ground = args
            .get("ground")
            .map(|options| scene::ground::apply(&mut scene, options))
            .transpose()?;
        // Preserve authoring data before animation sampling or replay strips it.
        let project = if name == "render" && args["bundle"] == true {
            let json = serde_json::to_vec(&scene)?;
            if json.len() > MAX_SOURCE {
                return Err("Scene exceeds 32 MB".into());
            }
            Some(json)
        } else {
            None
        };
        if name == "render" {
            scene::render::check_tracks(&scene, args)?;
        }
        let replay = pose(name, &mut scene, args)?;
        if name == "surface_contact" {
            let mut result = scene::contact::report(&scene, args)?;
            result["revision"] = json!(id);
            if let Some(info) = replay {
                result["replay"] = info;
            }
            return Ok(result);
        }
        if name == "sample" {
            scene::counts(&scene.to_string())?;
            return Ok(if select.is_some() {
                let mut result = response(json!({"revision":id}), scene, select);
                if let Some(info) = replay {
                    result["replay"] = info;
                }
                result
            } else {
                scene
            });
        }
        if name == "export_cad" {
            return scene::cad::export(id, &scene, args);
        }
        if name == "export_glb" {
            if args.get("time").is_some() {
                scene.as_object_mut().unwrap().remove("animation");
            }
            let playback = if let Some(motion) = args.get("motion") {
                if args.get("time").is_some() {
                    return Err("Use time or motion, not both".into());
                }
                if let Some(steps) = number(motion, "steps")? {
                    if !motion
                        .as_object()
                        .is_some_and(|m| m.keys().all(|k| k == "steps" || k == "control"))
                    {
                        return Err("Expected motion with either fps or steps".into());
                    }
                    Some(scene::glb::Motion::Physics(
                        steps as u64,
                        scene::physics::control::recording(motion)?,
                    ))
                } else {
                    Some(scene::glb::Motion::authored(motion)?)
                }
            } else {
                None
            };
            let mut receipt = compile(&scene.to_string(), playback, args.get("product"))?;
            if let Some(info) = replay {
                receipt["replay"] = info;
            }
            receipt["revision"] = json!(id);
            return Ok(receipt);
        }
        return Ok(scene::render::run(
            id, scene, args, replay, project, ground, false,
        )?);
    }
    if name == "audit_meshes" {
        let (id, mut source) = read(&db, rev)?;
        if let Some(changes) = args.get("changes") {
            if !changes
                .as_object()
                .is_some_and(|fields| fields.keys().all(|key| key == "assets"))
            {
                return Err("Mesh preview accepts only assets".into());
            }
            source = patch(serde_json::from_str(&source)?, changes)?.to_string();
        }
        let offset = args
            .get("offset")
            .map(|v| {
                v.as_u64()
                    .filter(|n| *n <= 9007199254740991)
                    .ok_or("Invalid offset")
            })
            .transpose()?
            .unwrap_or(0);
        let limit = number(args, "limit")?.unwrap_or(16);
        if limit > 64 {
            return Err("Invalid mesh limit".into());
        }
        let asset = args
            .get("asset")
            .map(|v| v.as_str().ok_or("Invalid asset name"))
            .transpose()?;
        return Ok(scene::audit(
            &source,
            id,
            asset,
            offset as usize,
            limit as usize,
        )?);
    }
    if name == "history" {
        let limit = number(args, "limit")?.unwrap_or(30);
        if limit > 500 {
            return Err("Invalid history limit".into());
        }
        let wins = match args.get("winsOnly") {
            None => false,
            Some(value) => value.as_bool().ok_or("Expected boolean winsOnly")?,
        };
        let has_wins = db.table_exists(None, "revision_wins")?;
        if wins && !has_wins {
            return Ok(json!([]));
        }
        let recorded = if has_wins {
            "EXISTS(SELECT 1 FROM revision_wins w WHERE w.revision=r.revision)"
        } else {
            "0"
        };
        let settings = if db.table_exists(None, "revision_render_settings")? {
            "EXISTS(SELECT 1 FROM revision_render_settings s WHERE s.revision=r.revision)"
        } else {
            "0"
        };
        let source = if wins {
            "revision_wins w JOIN revisions r USING(revision)"
        } else {
            "revisions r"
        };
        let mut q=db.prepare(&format!("SELECT r.revision,r.created,r.label,{recorded},{settings} FROM {source} ORDER BY r.revision DESC LIMIT ?"))?;
        let rows = q.query_map([limit], |r| {
            let mut row = json!({
                "revision":r.get::<_,i64>(0)?,
                "created":r.get::<_,String>(1)?,
                "label":r.get::<_,String>(2)?
            });
            if r.get::<_, bool>(3)? {
                row["verifiedWin"] = json!(true);
            }
            if r.get::<_, bool>(4)? {
                row["renderSettings"] = json!(true);
            }
            Ok(row)
        })?;
        return Ok(Value::Array(rows.collect::<rusqlite::Result<Vec<_>>>()?));
    }
    let base = number(args, "base")?.ok_or("Missing base")?;
    let label = args["label"].as_str().ok_or("Missing label")?.trim();
    if !(1..=120).contains(&label.encode_utf16().count()) {
        return Err("Expected a label of 1–120 characters".into());
    }
    let mut edit_base = None;
    let mut imported = None;
    let mut picked = None;
    let mut scene = match name {
        "import_obj" => {
            let key = args["name"].as_str().ok_or("Expected asset name")?;
            let asset = scene::import_obj(args["text"].as_str().ok_or("Expected OBJ text")?)?;
            imported = Some((key, asset["indices"].as_array().unwrap().len() / 3));
            patch(
                serde_json::from_str(&read(&db, Some(base))?.1)?,
                &json!({"assets":{(key):asset}}),
            )?
        }
        "edit" => {
            let changes = &args["changes"];
            let source = read(&db, Some(base))?.1;
            let candidate = patch(serde_json::from_str(&source)?, changes)?;
            let parts = changes["parts"].as_object().filter(|p| {
                changes.as_object().is_some_and(|c| c.len() == 1)
                    && p.len() <= 32
                    && p.values()
                        .any(|part| part["asset"].is_object() || part["material"].is_object())
            });
            if parts.is_some() || args.get("deliver").is_some() {
                edit_base = Some((source, parts));
            }
            candidate
        }
        "replace" if args["scene"].get("library").is_some() => library::import(&args["scene"])?,
        "replace" if args["scene"].get("renderId").is_some() => {
            let (value, pick) = combine_reviews(&db, base, &args["scene"])?;
            picked = Some(pick);
            value
        }
        "replace" => args["scene"].clone(),
        "restore" => {
            let target = serde_json::from_str(&read(&db, Some(rev.ok_or("Missing revision")?))?.1)?;
            match (args.get("only"), args.get("keep")) {
                (None, None) => target,
                (Some(_), Some(_)) => {
                    return Err("Choose only or keep for selective restore".into())
                }
                (only, keep) => {
                    let source = read(&db, Some(base))?.1;
                    let current = serde_json::from_str(&source)?;
                    edit_base = Some((source, None));
                    if let Some(paths) = only {
                        transfer(target, current, paths)?
                    } else {
                        transfer(current, target, keep.unwrap())?
                    }
                }
            }
        }
        _ => return Err("Unknown project command".into()),
    };
    if let Some(title) = scene["name"].as_str() {
        scene["name"] = json!(title.trim())
    }
    let reviewed = picked.as_ref().map(|_| scene.to_string());
    scene::normalize(&mut scene)?;
    let source = serde_json::to_string(&scene)?;
    if reviewed.is_some_and(|v| v != source) {
        return Err("Preview normalization changed the scene".into());
    }
    if source.len() > MAX_SOURCE {
        return Err("Scene exceeds 32 MB".into());
    }
    let contacts = if let Some(checks) = args.get("contacts") {
        Some(scene::contact::verify(&source, checks)?)
    } else {
        scene::counts(&source)?;
        None
    };
    let report = match edit_base {
        Some((original, Some(parts))) => {
            copy_report(serde_json::from_str(&original)?, &scene, parts)
                .map(|v| ("verifiedCopies", v))
        }
        Some((original, None)) => {
            scalar_diff(&serde_json::from_str(&original)?, &scene).map(|v| ("verifiedChanges", v))
        }
        None => None,
    };
    let finish = |mut receipt: Value| {
        if let Some(rows) = contacts {
            receipt["contacts"] = rows;
        }
        if let Some((key, value)) = report {
            receipt[key] = value;
        }
        Ok(receipt)
    };
    if let Some(options) = args.get("deliver") {
        let latest: i64 =
            db.query_row("SELECT max(revision) FROM revisions", [], |row| row.get(0))?;
        if latest != base {
            return Err(CONFLICT.into());
        }
        let fields = select.map(|paths| selected_fields(&scene, paths));
        #[cfg(feature = "web-export")]
        if options.get("winningInputs").is_some() {
            if options
                .as_object()
                .unwrap()
                .keys()
                .any(|k| !matches!(k.as_str(), "winningInputs" | "retime"))
            {
                return Err("Use only winningInputs and optional retime for game delivery".into());
            }
            let reference = &options["winningInputs"];
            let origin = if reference == "base" {
                Some(base)
            } else if let Some(obj) = reference.as_object() {
                if obj.len() != 1 {
                    return Err("Expected only revision in winningInputs reference".into());
                }
                Some(number(reference, "revision")?.ok_or("Expected winningInputs.revision")?)
            } else {
                None
            };
            let resolved = origin
                .map(|id| resolve_inputs(&db, id, options, "winningInputs"))
                .transpose()?;
            let options = resolved.as_ref().unwrap_or(options);
            let mut receipt =
                scene::physics::replay::package::export(scene, options, |receipt, winning| {
                    if let Some(id) = origin {
                        receipt["inputsRevision"] = json!(id);
                    }
                    let id = commit(&db, base, label, &source, winning.map(Delivery::Game))
                        .map_err(|e| e.to_string())?;
                    receipt["revision"] = json!(id);
                    Ok(())
                })?;
            if let Some(fields) = fields {
                receipt["fields"] = fields;
            }
            return finish(receipt);
        }
        // Saved bundles return paths. An explicit false carries no render
        // override and must preserve pixel reuse when promoting a preview.
        let mut normalized;
        let options = if options.get("inline").is_some() || options.get("device").is_some() {
            normalized = options.clone();
            let fields = normalized.as_object_mut().unwrap();
            if fields
                .shift_remove("inline")
                .is_some_and(|inline| inline != false)
            {
                return Err("Saved deliveries require inline:false or omitted inline".into());
            }
            // Canonicalize before inheriting settings, including preview promotion.
            if let Some(device) = fields.shift_remove("device") {
                if fields.insert("backend".into(), device).is_some() {
                    return Err("Use either deliver.backend or deliver.device".into());
                }
            }
            &normalized
        } else {
            options
        };
        let composite = args["scene"].get("take").is_some() && picked.is_some();
        let no_render_overrides = options
            .as_object()
            .is_some_and(|o| o.keys().all(|k| k == "product"));
        let reuse_pixels = !composite && no_render_overrides;
        let inherited = if composite && no_render_overrides {
            let mut same_size = options.clone();
            same_size["scale"] = json!(1);
            Some(picked.as_ref().unwrap().scaled_delivery(&same_size)?)
        } else if options.get("scale").is_some() {
            Some(
                picked
                    .as_ref()
                    .ok_or("deliver.scale requires scene:{renderId}")?
                    .scaled_delivery(options)?,
            )
        } else {
            render_request(&db, options, true)?
        };
        let inherit_pose = options.get("settingsFrom").is_none();
        let mut options = match inherited {
            Some(request) => request,
            None => scene::render::delivery_options(options)?,
        };
        if let Some(pick) = picked.as_ref().filter(|_| inherit_pose) {
            pick.inherit_pose(&mut options)
        }
        let retraced = picked.is_some() && !reuse_pixels;
        let reuse = picked.filter(|_| reuse_pixels);
        let mut receipt = if let Some(preview) = reuse {
            preview.deliver(base + 1, scene, &source, options.get("product"))?
        } else {
            let replay = pose("render", &mut scene, &options)?;
            scene::render::run(
                base + 1,
                scene,
                &options,
                replay,
                Some(source.as_bytes().to_vec()),
                None,
                true,
            )?
        };
        if let Err(e) = commit(&db, base, label, &source, Some(Delivery::Image(&receipt))) {
            // Derive the directory from the internal render ID, never user input.
            if let Some(id) = receipt["renderId"].as_str() {
                let _ = fs::remove_dir_all(home()?.join("renders").join(id));
            }
            return Err(e);
        }
        if let Some(mut request) = receipt.as_object_mut().unwrap().shift_remove("_request") {
            if retraced {
                // Confirm the resolved trace without echoing large inputs such as replay tapes.
                request.as_object_mut().unwrap().retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "width"
                            | "height"
                            | "samples"
                            | "sampleSeed"
                            | "sampler"
                            | "backend"
                            | "denoise"
                            | "toneMapping"
                            | "adaptive"
                            | "time"
                            | "exposure"
                    )
                });
                receipt["renderSettings"] = request;
            }
        }
        if let Some(fields) = fields {
            receipt["fields"] = fields
        }
        return finish(receipt);
    }
    let revision = commit(&db, base, label, &source, None)?;
    if let Some((name, triangles)) = imported {
        return Ok(json!({"revision":revision,"name":name,"triangles":triangles}));
    }
    finish(response(json!({"revision":revision}), scene, select))
}

#[cfg(test)]
mod receipt_tests {
    use super::*;
    #[test]
    fn dotted_edits_match_nested_merges_and_keep_literal_dots() {
        let scene = json!({"materials":{"Mint.blue":{"color":"#112233","roughness":0.4}},
            "camera":{"eye":[0,1,2]},"parts":{"roof":{"material":"Mint.blue"}}});
        let flat = json!({"materials.Mint.blue.color":"#ffcf52","materials.Mint.blue.roughness":0.1,
            "camera.eye":[1,2,3],"parts.roof.material":"other","name":"New"});
        let nested = json!({"materials":{"Mint.blue":{"color":"#ffcf52","roughness":0.1}},
            "camera":{"eye":[1,2,3]},"parts":{"roof":{"material":"other"}},"name":"New"});
        assert_eq!(
            patch(scene.clone(), &flat).unwrap(),
            patch(scene, &nested).unwrap()
        );
    }

    #[test]
    fn dotted_edits_reject_conflicts_and_missing_fields() {
        let scene = json!({"materials":{"Mint":{"color":"#112233"}},
            "shapes":{"rim":{"kind":"lathe"}}});
        for changes in [
            json!({"materials.Mint.color":"x","materials":{}}),
            json!({"materials":{},"materials.Mint.color":"x"}),
            json!({"materials.Mint.color":"x","set":{}}),
            json!({"materials.Mint.colour":"x"}),
            json!({"materials.Missing.color":"x"}),
            json!({"materials.Mint.color":{"copyAs":"x"}}),
            json!({"shapes.rim.kind":"diamond"}),
            json!({"version.major":2}),
        ] {
            assert!(patch(scene.clone(), &changes).is_err(), "{changes}");
        }
    }

    #[test]
    fn named_additions_and_removals_are_bounded_and_distinct_from_scalar_receipts() {
        let base = json!({"parts":{"a/b~":{"material":"x"},"other":{"material":"x"}},"materials":{"x":{"color":"red"}}});
        let next = json!({"parts":{"other":{"material":"y"},"added":{"material":"x"}},"materials":{"x":{"color":"red"},"y":{"color":"blue"}}});
        assert_eq!(
            source_diff(&base, &next),
            json!({
                "complete":true,"fields":{"/parts/other/material":["x","y"]},
                "newDefinitions":[{"part":"other","field":"material","from":"x","to":"y","fields":{"/color":["red","blue"]}}],
                "added":["/parts/added"],"removed":["/parts/a~1b~0"]
            })
        );
        assert!(scalar_diff(&base, &next).is_none());
        let mut many = json!({});
        for n in 0..8 {
            many[n.to_string()] = json!(n)
        }
        assert_eq!(
            source_diff(&json!({}), &many)["added"]
                .as_array()
                .unwrap()
                .len(),
            8
        );
        many["extra"] = json!(1);
        for (before, after, section) in [
            (json!({}), many.clone(), "added"),
            (many.clone(), json!({}), "removed"),
        ] {
            let report = source_diff(&before, &after);
            assert_eq!(report["complete"], true);
            assert_eq!(report[section].as_array().unwrap().len(), 9);
        }
        for n in 8..32 {
            many[n.to_string()] = json!(n);
        }
        assert_eq!(source_diff(&many, &json!({})), json!({"complete":false}));
    }

    #[test]
    fn expanded_reports_are_bounded_by_count_and_serialized_size() {
        let compare = |count, value: &str| {
            source_diff(&json!({"x":vec![0;count]}), &json!({"x":vec![value;count]}))
        };
        let short = compare(32, "a");
        assert_eq!(short["fields"].as_object().unwrap().len(), 32);
        assert_eq!(short["fields"]["/x/31"], json!([0, "a"]));
        let fallback = json!({"complete":false,"changedRoots":["/x"]});
        assert_eq!(compare(33, "a"), fallback);
        let escaped = "\"".repeat(72);
        assert_eq!(compare(9, &escaped), fallback);
        assert_eq!(compare(8, &escaped)["complete"], true);
    }

    #[test]
    fn structural_changes_report_only_affected_roots() {
        let old = json!({"a~/":[1], "same":true, "gone":null});
        let new = json!({"a~/":[1,2], "same":true, "new":null});
        assert_eq!(
            source_diff(&old, &new),
            json!({"complete":false,"changedRoots":["/a~0~1","/gone","/new"]})
        );
    }

    #[test]
    fn complete_scalar_changes_only() {
        let source = json!({"a~/":[1,true]});
        assert_eq!(scalar_diff(&source, &source), Some(json!({})));
        assert_eq!(
            scalar_diff(&source, &json!({"a~/":[2,false]})),
            Some(json!({"/a~0~1/0":[1,2],"/a~0~1/1":[true,false]}))
        );
        for changed in [
            json!({"a~/":[2]}),
            json!({"b":[1,true]}),
            json!({"a~/":[3,"x".repeat(81)]}),
            json!({"a~/":[2,{}]}),
        ] {
            assert!(scalar_diff(&source, &changed).is_none());
        }
        assert!(scalar_diff(&json!(vec![0; 9]), &json!(vec![1; 9])).is_none());
    }
}
