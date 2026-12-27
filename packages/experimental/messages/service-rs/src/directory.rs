//! Mutable source labels remain separate from message revisions and are scoped to conversations.
use crate::{Error, Store};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Source-observed labels for one participant, or the conversation when sender is empty.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryEntry {
    pub conversation: String,
    pub sender: String,
    pub identity: Option<String>,
    pub nickname: Option<String>,
    pub remark: Option<String>,
    pub member_name: Option<String>,
    pub conversation_name: Option<String>,
}
/// Whether a native user name owns a WeChat account directory, named after the user plus a short suffix.
fn own_identity(account: &str, identity: &str) -> bool {
    account == identity
        || account
            .strip_prefix(identity)
            .and_then(|rest| rest.strip_prefix('_'))
            .is_some_and(|suffix| {
                suffix.len() == 4 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
}

impl Store {
    /// Atomically replaces observed labels without changing message bodies or revisions.
    pub fn upsert_directory(
        &mut self,
        account: &str,
        grants: &[String],
        entries: &[DirectoryEntry],
    ) -> Result<(), Error> {
        if account.is_empty() || entries.len() > 1000 {
            return Err(Error::Record);
        }
        let tx = self.db.transaction()?;
        for entry in entries {
            if entry.conversation.is_empty()
                || (!grants.is_empty() && !grants.contains(&entry.conversation))
            {
                return Err(Error::Scope);
            }
            if [&entry.conversation, &entry.sender]
                .iter()
                .any(|s| s.len() > 4096)
                || [
                    &entry.identity,
                    &entry.nickname,
                    &entry.remark,
                    &entry.member_name,
                    &entry.conversation_name,
                ]
                .iter()
                .any(|s| s.as_ref().is_some_and(|v| v.is_empty() || v.len() > 4096))
            {
                return Err(Error::Record);
            }
            let payload = serde_json::to_string(entry).map_err(|_| Error::Record)?;
            tx.execute("INSERT INTO directory(account,conversation,sender,payload) VALUES(?1,?2,?3,?4) ON CONFLICT(account,conversation,sender) DO UPDATE SET payload=excluded.payload",params![account,entry.conversation,entry.sender,payload])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Enriches an already-authorized query record; no caller-supplied path or global lookup is accepted.
    pub(crate) fn enrich_names(&self, item: &mut Value) -> Result<(), Error> {
        let account = item["accountId"].as_str().ok_or(Error::Record)?;
        let conversation = item["conversationId"].as_str().ok_or(Error::Record)?;
        let load = |sender: &str| -> Result<Option<DirectoryEntry>, Error> {
            let payload: Option<String> = self.db.query_row("SELECT payload FROM directory WHERE account=?1 AND conversation=?2 AND sender=?3",params![account,conversation,sender],|r|r.get(0)).optional()?;
            payload
                .map(|s| serde_json::from_str(&s).map_err(|_| Error::Record))
                .transpose()
        };
        let conversation_entry = load("")?;
        let sender = item.get("senderId").and_then(Value::as_str);
        let participant = sender.map(load).transpose()?.flatten();
        let conversation_name = conversation_entry
            .as_ref()
            .and_then(|e| e.conversation_name.clone());
        let resolved = participant.as_ref().and_then(|e| {
            e.remark
                .as_ref()
                .map(|n| (n.clone(), "remark"))
                .or_else(|| {
                    e.member_name
                        .as_ref()
                        .map(|n| (n.clone(), "group_member_name"))
                })
                .or_else(|| e.nickname.as_ref().map(|n| (n.clone(), "nickname")))
        });
        let has_sender = sender.is_some();
        let from_self = item["platform"] == "wechat"
            && participant
                .as_ref()
                .and_then(|entry| entry.identity.as_deref())
                .is_some_and(|identity| own_identity(account, identity));
        item["conversationName"] = json!(conversation_name);
        if has_sender {
            item["fromSelf"] = json!(from_self);
            item["senderIdentity"] = json!(participant.as_ref().and_then(|e| e.identity.clone()));
            item["senderName"] = json!(resolved.as_ref().map(|(n, _)| n));
            item["senderNameSource"] = json!(resolved.as_ref().map(|(_, s)| s));
            item["senderLabels"] = json!({"nickname":participant.as_ref().and_then(|e|e.nickname.clone()),"remark":participant.as_ref().and_then(|e|e.remark.clone()),"groupMemberName":participant.as_ref().and_then(|e|e.member_name.clone())});
        }
        Ok(())
    }
}
