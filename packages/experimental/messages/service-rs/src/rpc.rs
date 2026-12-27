//! One host-owned stdio session. Account authorization is supplied at process startup.
use crate::{read_frame, write_frame, Error, Message, Store};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::{self, Read, Write},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    jsonrpc: String,
    id: u64,
    method: String,
    params: Value,
}

/// Serves bounded JSON-RPC frames until EOF. Invalid framing terminates the session.
pub fn serve(
    store: &mut Store,
    accounts: HashSet<String>,
    grants: Vec<String>,
    input: &mut impl Read,
    output: &mut impl Write,
    max_frame: u32,
) -> io::Result<()> {
    serve_dispatch(input, output, max_frame, |method, params| {
        dispatch(store, &accounts, &grants, method, params).map_err(|e| e.to_string())
    })
}

/// Native capability owners and immutable grants held for one stdio session.
pub struct NativeOwners<'a> {
    pub store: std::sync::Arc<std::sync::Mutex<Store>>,
    pub capture: &'a crate::capture::CaptureManager,
    pub provider: &'a crate::qq::Manager,
    pub management: &'a crate::management::Management,
    pub accounts: HashSet<String>,
    pub grants: Vec<String>,
}
/// Serves native queries and Host-only capture controls over the same bounded session.
pub fn serve_shared(
    owners: NativeOwners<'_>,
    input: &mut impl Read,
    output: &mut impl Write,
    max_frame: u32,
) -> io::Result<()> {
    let NativeOwners {
        store,
        capture,
        provider,
        management,
        accounts,
        grants,
    } = owners;
    let epoch = uuid::Uuid::new_v4().to_string();
    serve_dispatch(input, output, max_frame, |method, params| {
        if method == "handshake" {
            if params["protocol_version"].as_u64() != Some(1) {
                return Err("unsupported_schema".into());
            }
            let article_support = store
                .lock()
                .map_err(|_| "store_unavailable")?
                .articles
                .is_some();
            return Ok(
                json!({"protocol_version":1,"storage":"sqlcipher","query_paging":1,"archive_import":1,"deletion_suppression":1,"directory_metadata":1,"source_checkpoint_paging":1,"media_chunks":1,"wechat_articles":u8::from(article_support),"wechat_article_publisher":u8::from(article_support),"wechat_contacts":1,"epoch":epoch,"methods":["query","get_messages","capture_list","provider_status","data_export_begin"]}),
            );
        }
        #[cfg(feature = "native-test-fixtures")]
        if method == "fixture_identity" {
            return Ok(json!({"pid":std::process::id()}));
        }
        #[cfg(feature = "native-test-fixtures")]
        if method == "fixture_crash" {
            std::process::exit(71);
        }
        if method == "data_import_finish" {
            let account = text(&params, "account").map_err(|e| e.to_string())?;
            if !capture.account_paused(account)?
                || !provider
                    .account_paused(account)
                    .map_err(|e| e.to_string())?
            {
                return Err("pause_sources_before_import".into());
            }
        }
        if method == "data_delete" {
            let account = text(&params, "account").map_err(|e| e.to_string())?;
            if params["confirmation"].as_str() != Some(account) {
                return Err("confirmation_required".into());
            }
            if !capture.account_paused(account)?
                || !provider
                    .account_paused(account)
                    .map_err(|e| e.to_string())?
            {
                return Err("pause_sources_before_deletion".into());
            }
            return management.delete(account).map_err(|e| e.to_string());
        }
        if method.starts_with("data_export_") || method.starts_with("data_import_") {
            return management
                .control(method, &params)
                .map_err(|e| e.to_string());
        }
        if method.starts_with("provider_") {
            return provider.control(method, &params).map_err(|e| e.to_string());
        }
        if method.starts_with("capture_") {
            return capture.control(method, &params);
        }
        if method == "query" && params["method"] == "get_source_status" {
            let account = text(&params, "account").map_err(|e| e.to_string())?;
            let mut result = capture.account_status(account)?;
            result["qq"] = provider
                .account_status(account)
                .map_err(|e| e.to_string())?;
            return Ok(result);
        }
        let mut store = store
            .lock()
            .map_err(|_| String::from("store_unavailable"))?;
        dispatch(&mut store, &accounts, &grants, method, params).map_err(|e| e.to_string())
    })
}

fn serve_dispatch(
    input: &mut impl Read,
    output: &mut impl Write,
    max_frame: u32,
    mut execute: impl FnMut(&str, Value) -> Result<Value, String>,
) -> io::Result<()> {
    while let Some(bytes) = read_frame(input, max_frame)? {
        let response = match serde_json::from_slice::<Request>(&bytes) {
            Ok(request) if request.jsonrpc == "2.0" => {
                match execute(&request.method, request.params) {
                    Ok(result) => json!({"jsonrpc":"2.0","id":request.id,"result":result}),
                    Err(error) => {
                        json!({"jsonrpc":"2.0","id":request.id,"error":{"code":-32000,"message":error.to_string()}})
                    }
                }
            }
            _ => {
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"invalid_request"}})
            }
        };
        let encoded = serde_json::to_vec(&response)?;
        if encoded.len() > max_frame as usize {
            let fallback = json!({"jsonrpc":"2.0","id":response["id"],"error":{"code":-32000,"message":"result_too_large"}});
            write_frame(output, &serde_json::to_vec(&fallback)?, max_frame)?;
        } else {
            write_frame(output, &encoded, max_frame)?;
        }
    }
    Ok(())
}

fn text<'a>(p: &'a Value, key: &str) -> Result<&'a str, Error> {
    p.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or(Error::Record)
}

fn dispatch(
    store: &mut Store,
    accounts: &HashSet<String>,
    grants: &[String],
    method: &str,
    p: Value,
) -> Result<Value, Error> {
    if method == "handshake" {
        if p.get("protocol_version").and_then(Value::as_u64) != Some(1) {
            return Err(Error::Schema);
        }
        return Ok(
            json!({"protocol_version":1,"storage":"sqlcipher","query_paging":1,"archive_import":1,"deletion_suppression":1,"directory_metadata":1,"source_checkpoint_paging":1,"media_chunks":1,"wechat_articles":u8::from(store.articles.is_some()),"wechat_article_publisher":u8::from(store.articles.is_some()),"wechat_contacts":1,"methods":["query","get_messages","ingest","open_consumer","read_events","ack_events","revoke_consumer"]}),
        );
    }
    let account = text(&p, "account")?;
    if !accounts.contains(account) {
        return Err(Error::Scope);
    }
    let limit = || {
        p.get("limit")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .ok_or(Error::Record)
    };
    match method {
        "source_checkpoint_page" => store.source_checkpoint_page(
            account,
            p.get("prefix")
                .and_then(Value::as_str)
                .ok_or(Error::Record)?,
            match p.get("after") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.as_str()),
                _ => return Err(Error::Record),
            },
            limit()?,
        ),
        "source_checkpoints" => store.source_status(account),
        "query" => {
            let conversation = p.get("conversationId").and_then(Value::as_str);
            if conversation.is_some_and(|c| !grants.is_empty() && !grants.iter().any(|g| g == c)) {
                return Err(Error::Scope);
            }
            match text(&p, "method")? {
                "get_messages" | "search_messages" => {
                    store.query_page(account, grants, &p, limit()?)
                }
                "get_wechat_article_scope" | "get_wechat_articles" => {
                    let source = text(&p, "sourceId")?;
                    let Some((articles, key)) = store
                        .articles
                        .as_ref()
                        .zip(store.wechat_article_source(account, source)?)
                    else {
                        return Ok(json!({"available":false}));
                    };
                    if p["method"] == "get_wechat_article_scope" {
                        return Ok(
                            json!({"available":true,"sourceKey":key,"generation":articles.generation(account)?}),
                        );
                    }
                    let cursor = match p.get("cursor") {
                        None => None,
                        Some(Value::String(value)) => Some(value.as_str()),
                        _ => return Err(Error::Record),
                    };
                    let publisher = match p.get("publisher") {
                        None => None,
                        Some(Value::String(value))
                            if crate::wechat_articles::publisher_id(value) =>
                        {
                            Some(value.as_str())
                        }
                        _ => return Err(Error::Record),
                    };
                    let mut page = articles.query_wechat_articles(
                        account,
                        &key,
                        grants,
                        cursor,
                        limit()?,
                        publisher,
                    )?;
                    page["sourceId"] = json!(source);
                    Ok(page)
                }
                "list_conversations" => store.conversations(account, grants, limit()?),
                "recent_conversations" => store.recent_conversations(account, grants, &p, limit()?),
                "list_contacts" => store.list_contacts(account, grants, &p, limit()?),
                "get_group" => store.group(account, grants, &p, limit()?),
                "get_change_marker" => store.change_marker(account),
                "get_context" => store.context(account, grants, text(&p, "messageId")?, limit()?),
                "get_source_status" => store.source_status(account),
                "get_media" => store.media_read(
                    account,
                    grants,
                    text(&p, "mediaId")?,
                    match p.get("offset") {
                        None => 0,
                        Some(value) => value.as_u64().ok_or(Error::Record)?,
                    },
                ),
                _ => Err(Error::Record),
            }
        }
        "get_messages" => {
            let conversation = p.get("conversation").and_then(Value::as_str);
            if conversation.is_some_and(|c| !grants.is_empty() && !grants.iter().any(|g| g == c)) {
                return Err(Error::Scope);
            }
            let items = store
                .messages(account, conversation, limit()?)?
                .into_iter()
                .filter(|m| grants.is_empty() || grants.contains(&m.conversation))
                .collect::<Vec<_>>();
            Ok(json!({"items":items}))
        }
        "media_observe" => {
            let descriptor =
                serde_json::from_value(p.get("descriptor").cloned().ok_or(Error::Record)?)
                    .map_err(|_| Error::Record)?;
            store.media_observe(account, grants, descriptor, text(&p, "reason")?)
        }
        "media_append" => {
            store.media_append(
                account,
                grants,
                text(&p, "mediaId")?,
                p.get("offset")
                    .and_then(Value::as_u64)
                    .ok_or(Error::Record)?,
                text(&p, "data")?,
            )?;
            Ok(json!({"stored":true}))
        }
        "media_finish" => {
            store.media_finish(account, grants, text(&p, "mediaId")?)?;
            Ok(json!({"available":true}))
        }
        "directory_upsert" => {
            let entries: Vec<crate::directory::DirectoryEntry> =
                serde_json::from_value(p.get("entries").cloned().ok_or(Error::Record)?)
                    .map_err(|_| Error::Record)?;
            store.upsert_directory(account, grants, &entries)?;
            Ok(json!({"updated":entries.len()}))
        }
        "ingest" => {
            let records: Vec<Message> =
                serde_json::from_value(p.get("messages").cloned().ok_or(Error::Record)?)
                    .map_err(|_| Error::Record)?;
            if records.len() > 1000 {
                return Err(Error::Record);
            }
            if records
                .iter()
                .any(|m| !grants.is_empty() && !grants.contains(&m.conversation))
            {
                return Err(Error::Scope);
            }
            let suppressed =
                store.ingest(text(&p, "source")?, account, text(&p, "cursor")?, &records)?;
            Ok(json!({"committed":true,"suppressed":suppressed}))
        }
        "open_consumer" => Ok(json!({"consumer_id":store.open_scoped_consumer(account, grants)?})),
        "read_events" | "ack_events" | "revoke_consumer" => {
            let consumer = text(&p, "consumer_id")?;
            if store.consumer_account(consumer)? != account {
                return Err(Error::Scope);
            }
            if method != "revoke_consumer" {
                store.authorize_consumer(consumer, account, grants)?;
            }
            match method {
                "read_events" => Ok(json!(store.read_events(consumer, limit()?)?)),
                "ack_events" => {
                    store.ack(consumer, text(&p, "next_cursor")?)?;
                    Ok(json!({"acknowledged":true}))
                }
                _ => {
                    store.revoke(consumer)?;
                    Ok(json!({"revoked":true}))
                }
            }
        }
        _ => Err(Error::Record),
    }
}
