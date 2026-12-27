//! Account-scoped chronological keyset pages. Cursors are validated against the complete query.
use crate::{Error, Store};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    version: u8,
    account: String,
    query: String,
    time: String,
    id: String,
}

fn optional<'a>(p: &'a Value, key: &str) -> Result<Option<&'a str>, Error> {
    match p.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if !s.is_empty() => Ok(Some(s)),
        _ => Err(Error::Record),
    }
}

/// Projects one stored message row to the public query fields, without names or attachments.
pub(crate) fn message_view(id: &str, payload: &str, revision: i64) -> Result<Value, Error> {
    let m: crate::Message = serde_json::from_str(payload).map_err(|_| Error::Record)?;
    Ok(
        json!({"messageId":id,"platform":m.platform,"accountId":m.account,"conversationId":m.conversation,"nativeId":m.native_id,"senderId":m.sender,"content":m.text,"contentType":"text","revision":revision,"status":"active","occurredAt":m.occurred_at}),
    )
}

impl Store {
    /// Reads chronological pages with exclusive tuple cursors and inclusive time bounds.
    /// Cursors cannot change account, grants, conversation, search, direction, or time bounds.
    /// New writes remain visible; this is a live view, not a retained database snapshot.
    pub fn query_page(
        &self,
        account: &str,
        grants: &[String],
        p: &Value,
        limit: u32,
    ) -> Result<Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let order = optional(p, "order")?.unwrap_or("asc");
        if !["asc", "desc"].contains(&order) {
            return Err(Error::Record);
        }
        let conversation = optional(p, "conversationId")?;
        if conversation.is_some_and(|c| !grants.is_empty() && !grants.iter().any(|g| g == c)) {
            return Err(Error::Scope);
        }
        let search = if p.get("method").and_then(Value::as_str) == Some("search_messages") {
            Some(optional(p, "query")?.ok_or(Error::Record)?)
        } else {
            None
        };
        let after = optional(p, "after")?;
        let before = optional(p, "before")?;
        let (a, b): (Option<f64>, Option<f64>) = self.db.query_row(
            "SELECT julianday(?1),julianday(?2)",
            params![after, before],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if (after.is_some() && a.is_none())
            || (before.is_some() && b.is_none())
            || a.zip(b).is_some_and(|(a, b)| a > b)
        {
            return Err(Error::Record);
        }
        let mut authorized = grants.to_vec();
        authorized.sort();
        authorized.dedup();
        let fingerprint = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&json!([
                    account,
                    authorized,
                    conversation,
                    search,
                    order,
                    after,
                    before
                ]))
                .map_err(|_| Error::Record)?
            )
        );
        let cursor: Option<Cursor> = optional(p, "cursor")?
            .map(|s| {
                if s.len() > 8192 {
                    return Err(Error::Record);
                }
                serde_json::from_str(s).map_err(|_| Error::Record)
            })
            .transpose()?;
        if cursor.as_ref().is_some_and(|c| {
            c.version != 1
                || c.account != account
                || c.query != fingerprint
                || c.time.is_empty()
                || c.id.is_empty()
        }) {
            return Err(Error::Scope);
        }
        let direction = if order == "desc" { "DESC" } else { "ASC" };
        let comparison = if order == "desc" { "<" } else { ">" };
        // Unconditional equality and tuple bounds let the conversation index serve the page.
        let conversation_filter = if conversation.is_some() {
            "json_extract(payload,'$.conversation')=?3"
        } else {
            "?3 IS NULL"
        };
        let cursor_filter = if cursor.is_some() {
            format!("(julianday(json_extract(payload,'$.occurred_at')),id) {comparison} (julianday(?7),?8)")
        } else {
            "?7 IS NULL AND ?8 IS NULL".into()
        };
        let sql = format!("SELECT id,payload,revision FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2))) AND {conversation_filter} AND (?4 IS NULL OR instr(json_extract(payload,'$.text'),?4)>0) AND (?5 IS NULL OR julianday(json_extract(payload,'$.occurred_at'))>=julianday(?5)) AND (?6 IS NULL OR julianday(json_extract(payload,'$.occurred_at'))<=julianday(?6)) AND {cursor_filter} ORDER BY julianday(json_extract(payload,'$.occurred_at')) {direction},id {direction} LIMIT ?9");
        let mut stmt = self.db.prepare(&sql)?;
        let mut rows = stmt.query(params![
            account,
            serde_json::to_string(&authorized).map_err(|_| Error::Record)?,
            conversation,
            search,
            after,
            before,
            cursor.as_ref().map(|c| &c.time),
            cursor.as_ref().map(|c| &c.id),
            limit + 1
        ])?;
        let mut items = Vec::new();
        let mut more = false;
        let mut encoded_bytes = 0usize;
        while let Some(row) = rows.next()? {
            if items.len() == limit as usize {
                more = true;
                break;
            }
            let mut item = message_view(
                &row.get::<_, String>(0)?,
                &row.get::<_, String>(1)?,
                row.get(2)?,
            )?;
            self.enrich_names(&mut item)?;
            self.enrich_media(&mut item)?;
            let size = serde_json::to_vec(&item).map_err(|_| Error::Record)?.len() + 1;
            // Reserve the maximum cursor and envelope inside the Host's 1 MiB IPC frame.
            if encoded_bytes + size > 1_048_576 - 16384 {
                if items.is_empty() {
                    return Err(Error::Record);
                }
                more = true;
                break;
            }
            encoded_bytes += size;
            items.push(item);
        }
        let next = if more {
            items
                .last()
                .map(|m| {
                    serde_json::to_string(&Cursor {
                        version: 1,
                        account: account.into(),
                        query: fingerprint,
                        time: m["occurredAt"].as_str().unwrap().into(),
                        id: m["messageId"].as_str().unwrap().into(),
                    })
                })
                .transpose()
                .map_err(|_| Error::Record)?
        } else {
            None
        };
        Ok(
            json!({"accountId":account,"items":items,"limited":more,"hasMore":more,"nextCursor":next,"order":order,"coverage":{"complete":false,"scope":"captured_records","absenceMeans":"not_observed"}}),
        )
    }
}
