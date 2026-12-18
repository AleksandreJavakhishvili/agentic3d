//! Compact discovery changes only the advertised detail. Dispatch and field
//! lookup both use the same complete, session-scoped definitions.
use serde_json::{json, Value};

pub struct Catalog {
    pub available: Vec<Value>,
    mode: Mode,
}

#[derive(PartialEq)]
enum Mode {
    Full,
    Compact,
    Index,
}

impl Catalog {
    pub fn new(args: &[String]) -> Result<Self, String> {
        let mode = match args.first().map(String::as_str) {
            Some("--compact") => Mode::Compact,
            Some("--index") => Mode::Index,
            _ => Mode::Full,
        };
        let names = &args[usize::from(mode != Mode::Full)..];
        let mut available = super::tools();
        if !names.is_empty() {
            for name in names {
                if !available.iter().any(|t| t["name"] == name.as_str()) {
                    return Err(format!("Unknown native tool {name}"));
                }
            }
            available.retain(|t| names.iter().any(|name| t["name"] == name.as_str()));
        }
        if mode != Mode::Full {
            available.push(json!({"name":"describe","description":"Compact listing omits nested fields and limits. Get full schema for tool or one argument, e.g. render and ground.",
                "inputSchema":{"type":"object","properties":{"tool":{"type":"string"},"argument":{"type":"string"}},"required":["tool"],"additionalProperties":false}}));
        }
        Ok(Self { available, mode })
    }

    pub fn listing(&self) -> Value {
        if self.mode == Mode::Index {
            return self.index(false);
        }
        let mut listing = json!({"tools":self.available});
        if self.mode == Mode::Compact {
            let mut delivery_example = None;
            for tool in listing["tools"].as_array_mut().unwrap() {
                if tool["name"] == "describe" {
                    continue;
                }
                let name = tool["name"].as_str().unwrap().to_owned();
                for (key, field) in tool["inputSchema"]["properties"]
                    .as_object_mut()
                    .unwrap()
                    .iter_mut()
                {
                    summarize(field);
                    // A string array alone led agents to send bare part IDs.
                    if key == "deliver" {
                        field["description"] = match &delivery_example {
                            Some(first) => json!(format!("Same options as {first}.deliver.")),
                            None => {
                                if crate::web_player_enabled() {
                                    delivery_example = Some(name.clone());
                                }
                                json!(crate::scene::render::delivery_hint())
                            }
                        };
                    }
                    if key == "select" {
                        field["description"] =
                            json!("JSON pointers like /parts/arm or [] for metadata only.");
                    }
                }
            }
        }
        listing
    }
    // Generate signatures from the same scoped schemas used by dispatch. Never
    // expose a second, independently maintained set of argument names.
    pub fn cli_help(&self) -> Value {
        let mut help = if self.mode == Mode::Index {
            self.index(true)
        } else {
            self.listing()
        };
        if self.mode != Mode::Index {
            help["usage"] = json!("TOOL 'JSON' or pipe JSON to TOOL -");
        }
        let can_replace = self.available.iter().any(|op| op["name"] == "replace");
        if can_replace {
            help["python"] = json!(
                "init python prints a standalone client with assembly, finish, part, save and call"
            );
        }
        if can_replace && std::env::var_os("AGENTIC3D_LIBRARY").is_some() {
            help["library"]=json!("Import ID.json directly with replace {base,label,scene:{library:ID,changes:{materials:{NAME:{color:HEX}}}},select:[],deliver:{width,height,samples}}. Changes optional.");
        }
        help
    }

    fn index(&self, cli: bool) -> Value {
        let (describe, operations) = self.available.split_last().unwrap();
        let mut description = String::from(
            "Call one operation. ! required, | choose one. describe gives field details.\n",
        );
        let mut names = Vec::new();
        for op in operations {
            let name = op["name"].as_str().unwrap();
            names.push(name);
            // The CLI compiler reads raw scene JSON from stdin.
            if cli && name == "compile_glb" {
                description.push_str("compile_glb < scene.json\n");
                continue;
            }
            let schema = &op["inputSchema"];
            let mut fields = Vec::new();
            let alternatives: Vec<_> = schema["oneOf"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|branch| match branch["required"].as_array()?.as_slice() {
                    [key] => key.as_str(),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
                .unwrap_or_default();
            if !alternatives.is_empty() {
                fields.push(format!("{}!", alternatives.join("|")));
            }
            for key in schema["properties"].as_object().unwrap().keys() {
                if !alternatives.contains(&key.as_str()) {
                    let required = schema["required"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|k| k == key);
                    fields.push(if required {
                        format!("{key}!")
                    } else {
                        key.clone()
                    });
                }
            }
            description.push_str(&format!("{name}({})\n", fields.join(",")));
        }
        if names.contains(&"edit") {
            description.push_str(r#"edit merges named fields, e.g. {"base":2,"label":"Move","changes":{"parts":{"arm":{"position":[1,2,3]}}}}. Add deliver at top level to save and export together. "#);
        }
        if operations
            .iter()
            .any(|op| op["inputSchema"]["properties"].get("select").is_some())
        {
            description
                .push_str("select takes JSON pointers like /parts/arm or [] for metadata only. ");
        }
        if operations
            .iter()
            .any(|op| op["inputSchema"]["properties"].get("deliver").is_some())
        {
            description.push_str(&crate::scene::render::delivery_hint());
            description.push(' ');
        }
        if names
            .iter()
            .any(|name| matches!(*name, "replay_game" | "time_action" | "export_game"))
        {
            description.push_str(r#"For game commands with revision, "base" in place of an input array loads that revision's verified win. "#);
        }
        if names.contains(&"replace") {
            description.push_str(crate::scene::render::PICK_HINT);
            description.push(' ');
        }
        if names.contains(&"render") {
            description.push_str("render {preview:true} for a smooth 320x240 check. render {revision:N,settingsFrom:N} rebuilds N’s saved bundle (PNG, GLB, scene, manifest) without saving. ");
        }
        if names.contains(&"history") {
            description.push_str("history lists newest first. renderSettings:true marks reusable bundles. winsOnly:true filters to revisions with verifiedWin before limit. ");
        }
        if names.contains(&"inspect") {
            description.push_str("inspect compareTo:revision gives sceneDiff, find searches names/materials/assets/kinds. controls lists numeric pointers. ");
        }
        if names.contains(&"restore") {
            description.push_str("restore only:[pointers] copies those fields from revision into base. keep:[pointers] preserves those base fields instead. ");
        }
        if names.contains(&"edit") {
            description.push_str(crate::ANIMATION_HINT);
            description.push(' ');
            description.push_str("Shared finish: changes.materials.ID={color:hex}. Small deliveries list all changes in verifiedChanges as pointer:[old,new]. changes.set:{\"/camera/eye/2\":12} replaces existing numbers. Local finish: changes.parts.ID.material={copyAs:newName,color:hex}. Local procedural shape: changes.parts.ID.asset={copyAs:newName,...overrides}. verifiedCopies confirms the entire scene matches the base except listed links and copies.");
        }
        if cli {
            return json!({"usage":"TOOL 'JSON' or pipe JSON to TOOL -. Run commands directly, e.g. describe '{\"tool\":\"TOOL\",\"argument\":\"FIELD\"}' (argument optional).","commands":description});
        }
        json!({"tools":[{"name":"invoke","description":description,
            "inputSchema":{"type":"object","properties":{"tool":{"type":"string","enum":names},"args":{"type":"object"}},"required":["tool"],"additionalProperties":false}},describe]})
    }

    // Move the arguments out of the envelope. A scene may occupy 32 MiB.
    pub fn resolve(&self, params: &mut Value) -> Result<(), String> {
        if self.mode != Mode::Index || params["name"] == "describe" {
            return Ok(());
        }
        if params["name"] != "invoke" {
            return Err("Use invoke or describe".into());
        }
        let envelope = params
            .get_mut("arguments")
            .and_then(Value::as_object_mut)
            .ok_or("Expected invoke arguments")?;
        let tool = envelope.remove("tool").ok_or("Missing tool")?;
        let args = envelope.remove("args").unwrap_or_else(|| json!({}));
        if !envelope.is_empty() || !args.is_object() {
            return Err("Expected tool and optional args object".into());
        }
        if tool == "describe" {
            return Err("Call describe directly".into());
        }
        params["name"] = tool;
        params["arguments"] = args;
        Ok(())
    }
}

pub fn describe(args: &Value, available: &[Value]) -> Result<Value, String> {
    let name = args["tool"].as_str().ok_or("Expected tool name")?;
    let tool = available
        .iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown native tool")?;
    match args.get("argument") {
        None => Ok(tool.clone()),
        Some(key) => tool["inputSchema"]["properties"]
            .get(key.as_str().ok_or("Expected argument name")?)
            .cloned()
            .ok_or_else(|| format!("Unknown {name} argument {key}")),
    }
}

// Retain scalar choices and defaults. Collapse alternate object shapes to a
// type union only when every branch declares a type.
fn summarize(field: &mut Value) {
    if let Some(types) = field["oneOf"].as_array().and_then(|options| {
        options
            .iter()
            .map(|v| v.get("type")?.as_str())
            .collect::<Option<std::collections::BTreeSet<_>>>()
    }) {
        field["type"] = json!(types);
    }
    if let Some(items) = field.get_mut("items") {
        summarize(items);
    }
    if let Some(map) = field.as_object_mut() {
        map.retain(|key, _| {
            matches!(
                key.as_str(),
                "type" | "items" | "enum" | "default" | "const"
            )
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;

    #[test]
    fn cli_index_lists_direct_commands_and_required_choices() {
        let catalog = Catalog::new(&["--index".into()]).unwrap();
        let help = catalog.cli_help();
        let commands = help["commands"].as_str().unwrap();
        assert!(!help.to_string().contains("invoke"));
        assert!(commands.contains("compile_glb < scene.json"));
        assert!(commands.contains("sample(time|replay!"));
        assert!(commands.contains("replay_game(revision|scene!"));
        for op in super::super::tools() {
            let name = op["name"].as_str().unwrap();
            if name == "compile_glb" {
                continue;
            }
            let line = commands
                .lines()
                .find(|line| line.starts_with(&format!("{name}(")))
                .unwrap();
            for key in op["inputSchema"]["properties"].as_object().unwrap().keys() {
                assert!(
                    line.split(['(', ')', '|', ',', '!'])
                        .any(|field| field == key),
                    "{line} missing {key}"
                );
            }
            for key in op["inputSchema"]["required"].as_array().unwrap() {
                assert!(line.contains(&format!("{}!", key.as_str().unwrap())));
            }
        }
    }

    #[test]
    fn compact_preserves_signatures_and_recovers_every_field() {
        let complete = super::super::tools();
        let catalog = Catalog::new(&["--compact".into()]).unwrap();
        let listing = catalog.listing();
        assert_eq!(
            listing["tools"].as_array().unwrap().len(),
            complete.len() + 1
        );
        for (i, original) in complete.iter().enumerate() {
            let name = &original["name"];
            let small = &listing["tools"][i];
            assert_eq!(small["name"], *name);
            let schema = &small["inputSchema"];
            for key in ["required", "additionalProperties", "oneOf"] {
                assert_eq!(schema[key], original["inputSchema"][key]);
            }
            let query = |args: Value| {
                call(
                    &json!({"name":"describe","arguments":args}),
                    &catalog.available,
                )
                .unwrap()
            };
            assert_eq!(query(json!({"tool":name})), *original);
            let properties = original["inputSchema"]["properties"].as_object().unwrap();
            assert_eq!(
                schema["properties"].as_object().unwrap().len(),
                properties.len()
            );
            for (key, field) in properties {
                let summary = &schema["properties"][key];
                assert!(summary.is_object());
                for attr in ["enum", "default", "const", "type"] {
                    if field.get(attr).is_some() {
                        assert_eq!(summary[attr], field[attr]);
                    }
                }
                assert_eq!(query(json!({"tool":name,"argument":key})), *field);
            }
        }
    }

    #[test]
    fn compact_lookup_cannot_escape_scope() {
        let catalog = Catalog::new(&["--compact".into(), "inspect".into()]).unwrap();
        let list = catalog.listing();
        assert_eq!(list["tools"].as_array().unwrap().len(), 2);
        assert_eq!(
            list["tools"][0]["inputSchema"]["properties"]["select"]["items"]["type"],
            "string"
        );
        assert!(
            list["tools"][0]["inputSchema"]["properties"]["select"]["description"]
                .as_str()
                .unwrap()
                .contains("/parts/")
        );
        for args in [
            json!({}),
            json!({"tool":"render"}),
            json!({"tool":"inspect","argument":"fake"}),
            json!({"tool":"inspect","argument":null}),
            json!({"tool":"inspect","oops":true}),
        ] {
            assert!(call(
                &json!({"name":"describe","arguments":args}),
                &catalog.available
            )
            .is_err());
        }
        for params in [
            json!({"name":"edit"}),
            json!({"name":"inspect","arguments":{"oops":1}}),
        ] {
            assert!(call(&params, &catalog.available).is_err());
        }
        assert!(Catalog::new(&["--compact".into(), "typo".into()]).is_err());
    }
}
