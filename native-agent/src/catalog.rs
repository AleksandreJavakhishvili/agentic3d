//! Compact discovery changes only the advertised detail. Dispatch and field
//! lookup both use the same complete, session-scoped definitions.
use serde_json::{json, Value};

pub struct Catalog {
    pub available: Vec<Value>,
    compact: bool,
}

impl Catalog {
    pub fn new(args: &[String]) -> Result<Self, String> {
        let compact = args.first().is_some_and(|s| s == "--compact");
        let names = &args[usize::from(compact)..];
        let mut available = super::tools();
        if !names.is_empty() {
            for name in names {
                if !available.iter().any(|t| t["name"] == name.as_str()) {
                    return Err(format!("Unknown native tool {name}"));
                }
            }
            available.retain(|t| names.iter().any(|name| t["name"] == name.as_str()));
        }
        if compact {
            available.push(json!({"name":"describe","description":"Compact listing omits nested fields and limits. Get full schema for tool or one argument, e.g. render and ground.",
                "inputSchema":{"type":"object","properties":{"tool":{"type":"string"},"argument":{"type":"string"}},"required":["tool"],"additionalProperties":false}}));
        }
        Ok(Self { available, compact })
    }

    pub fn listing(&self) -> Value {
        let mut listing = json!({"tools":self.available});
        if self.compact {
            for tool in listing["tools"].as_array_mut().unwrap() {
                if tool["name"] == "describe" {
                    continue;
                }
                for (key, field) in tool["inputSchema"]["properties"]
                    .as_object_mut()
                    .unwrap()
                    .iter_mut()
                {
                    summarize(field);
                    // A string array alone led agents to send bare part IDs.
                    if key == "select" {
                        field["description"] =
                            json!("JSON pointers like /parts/arm or [] for metadata only.");
                    }
                }
            }
        }
        listing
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
