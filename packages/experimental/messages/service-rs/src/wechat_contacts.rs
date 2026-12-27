//! WeChat friends, groups and members: bounded source reads and their atomically replaced store copy.
use crate::{Error, Store};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

/// Largest accepted label; longer source values count as absent.
const MAX_LABEL_BYTES: usize = 4096;
/// Largest accepted group announcement; a longer one counts as absent.
const MAX_ANNOUNCEMENT_BYTES: usize = 16_384;
/// Rows accepted from one contact read, bounding the memory held before the atomic replacement.
pub(crate) const MAX_CONTACT_ROWS: usize = 1_000_000;
/// Response bytes left for the envelope inside the Host's 1 MiB IPC frame.
const PAGE_BYTES: usize = 1_048_576 - 16_384;
/// Accounts that belong to the WeChat client itself.
const CLIENT_ACCOUNTS: [&str; 14] = [
    "filehelper",
    "fmessage",
    "medianote",
    "floatbottle",
    "qmessage",
    "qqmail",
    "tmessage",
    "weixin",
    "newsapp",
    "notifymessage",
    "notification_messages",
    "helper_entry",
    "masssendapp",
    "brandsessionholder",
];

/// Relationship of one directory entry to the signed-in account.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ContactKind {
    Friend,
    Group,
    Official,
    Other,
}
impl ContactKind {
    fn name(self) -> &'static str {
        match self {
            Self::Friend => "friend",
            Self::Group => "group",
            Self::Official => "official",
            Self::Other => "other",
        }
    }
}

/// One source contact row. Group fields stay empty for every other kind.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Contact {
    pub id: String,
    pub kind: ContactKind,
    pub nickname: Option<String>,
    pub remark: Option<String>,
    pub alias: Option<String>,
    /// Lowercase source spelling used for ordering, such as the pinyin of a Chinese name.
    pub sort: String,
    pub owner: Option<String>,
    pub announcement: Option<String>,
    /// Absent when the source stores no member list.
    pub members: Option<usize>,
}
impl Contact {
    fn name(&self) -> &str {
        self.remark
            .as_deref()
            .or(self.nickname.as_deref())
            .or(self.alias.as_deref())
            .unwrap_or(&self.id)
    }
}

/// One member in the source order of its group.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GroupMember {
    pub group: String,
    pub member: String,
    pub member_name: Option<String>,
    pub nickname: Option<String>,
    pub remark: Option<String>,
    pub friend: bool,
}

/// Nickname and remark by native user name.
pub(crate) type Labels = HashMap<String, (Option<String>, Option<String>)>;

/// Complete contact data of one source snapshot.
#[derive(Default)]
pub(crate) struct ContactBook {
    pub labels: Labels,
    /// Group nicknames by group and member.
    pub member_names: HashMap<String, BTreeMap<String, String>>,
    pub contacts: Vec<Contact>,
    pub members: Vec<GroupMember>,
}

/// Maps a native user or group name to its message table.
pub fn conversation(id: &str) -> String {
    format!("Msg_{:x}", md5::compute(id.as_bytes()))
}

fn label(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.trim().is_empty() && text.len() <= MAX_LABEL_BYTES)
}

fn columns(db: &Connection, table: &str) -> Result<HashSet<String>, String> {
    db.prepare(&format!("PRAGMA table_info({table})"))
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect()
        })
        .map_err(|_| "unsupported_source_schema".into())
}

fn column<'a>(present: &HashSet<String>, names: &[&'a str]) -> &'a str {
    names
        .iter()
        .find(|name| present.contains(**name))
        .copied()
        .unwrap_or("NULL")
}

fn kind(id: &str, local_type: Option<i64>, deleted: bool) -> ContactKind {
    if id.ends_with("@chatroom") {
        ContactKind::Group
    } else if id.starts_with("gh_") {
        ContactKind::Official
    } else if deleted
        || CLIENT_ACCOUNTS.contains(&id)
        // Type 0 is no contact and type 3 is known only through a shared group.
        || matches!(local_type, Some(0 | 3))
    {
        ContactKind::Other
    } else {
        ContactKind::Friend
    }
}

/// Reads one protobuf varint and advances the input.
fn varint(input: &mut &[u8]) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let (byte, rest) = input.split_first()?;
        *input = rest;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

/// Visits every length-delimited field; other wire types are skipped. Returns None for malformed input.
fn protobuf_fields<'a>(mut input: &'a [u8], mut visit: impl FnMut(u64, &'a [u8])) -> Option<()> {
    while !input.is_empty() {
        let tag = varint(&mut input)?;
        let skipped = match tag & 7 {
            0 => {
                varint(&mut input)?;
                continue;
            }
            1 => 8,
            2 => usize::try_from(varint(&mut input)?).ok()?,
            5 => 4,
            _ => return None,
        };
        let field = input.get(..skipped)?;
        input = &input[skipped..];
        if tag & 7 == 2 {
            visit(tag >> 3, field);
        }
    }
    Some(())
}

/// Decodes the member list of a group: repeated field 1 holds the user name (1) and group nickname (2).
fn group_members(input: &[u8]) -> Option<Vec<(String, Option<String>)>> {
    let mut members = Vec::new();
    let mut valid = true;
    protobuf_fields(input, |number, user| {
        if number != 1 {
            return;
        }
        let (mut name, mut display) = (None, None);
        let parsed = protobuf_fields(user, |number, value| match number {
            1 => name = std::str::from_utf8(value).ok().map(str::to_owned),
            2 => display = std::str::from_utf8(value).ok().map(str::to_owned),
            _ => {}
        });
        valid &= parsed.is_some();
        if let Some(name) = label(name) {
            members.push((name, label(display)));
        }
    })?;
    valid.then_some(members)
}

struct Room {
    owner: Option<String>,
    members: Option<Vec<(String, Option<String>)>>,
}

fn rooms(db: &Connection) -> Result<HashMap<String, Room>, String> {
    let present = columns(db, "chat_room")?;
    let username = column(&present, &["username", "user_name"]);
    if username == "NULL" {
        return Ok(HashMap::new());
    }
    let owner = column(&present, &["owner"]);
    let buffer = column(&present, &["ext_buffer"]);
    db.prepare(&format!(
        "SELECT {username},{owner},{buffer} FROM chat_room"
    ))
    .and_then(|mut statement| {
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    Room {
                        owner: label(row.get(1)?),
                        members: row
                            .get::<_, Option<Vec<u8>>>(2)?
                            .and_then(|bytes| group_members(&bytes)),
                    },
                ))
            })?
            .filter_map(|row| match row {
                Ok((name, room)) => name.map(|name| Ok((name, room))),
                Err(error) => Some(Err(error)),
            })
            .collect()
    })
    .map_err(|_| "source_content_failed".into())
}

fn announcements(db: &Connection, limit: usize) -> Result<HashMap<String, String>, String> {
    let present = columns(db, "chat_room_info_detail")?;
    let username = column(&present, &["username_", "username"]);
    let text = column(&present, &["announcement_", "announcement"]);
    if username == "NULL" || text == "NULL" {
        return Ok(HashMap::new());
    }
    db.prepare(&format!(
        "SELECT {username},{text} FROM chat_room_info_detail WHERE {username} IS NOT NULL AND {text} IS NOT NULL"
    ))
    .and_then(|mut statement| {
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get::<_, String>(1)?)))?
            .filter(|row| {
                row.as_ref()
                    .map_or(true, |(_, text)| !text.trim().is_empty() && text.len() <= limit)
            })
            .collect()
    })
    .map_err(|_| "source_content_failed".into())
}

/// Reads labels, contacts, groups and members from one open contact database.
/// Labels cover the whole account; contacts and members stay inside non-empty conversation grants.
pub(crate) fn load(
    db: &Connection,
    grants: &[String],
    max_text_bytes: usize,
) -> Result<ContactBook, String> {
    let present = columns(db, "contact")?;
    let username = column(&present, &["username", "user_name"]);
    if username == "NULL" {
        return Err("unsupported_source_schema".into());
    }
    let nickname = column(&present, &["nick_name", "nickname"]);
    let remark = column(&present, &["remark"]);
    let sql = format!(
        "SELECT {username},{nickname},{remark},{},{},{},{},{} FROM contact ORDER BY 1",
        column(&present, &["alias"]),
        column(&present, &["local_type"]),
        column(&present, &["delete_flag"]),
        column(&present, &["quan_pin"]),
        column(&present, &["remark_quan_pin"]),
    );
    let mut book = ContactBook::default();
    let mut rooms = rooms(db)?;
    let mut announcements = announcements(db, max_text_bytes.min(MAX_ANNOUNCEMENT_BYTES))?;
    let mut statement = db.prepare(&sql).map_err(|_| "unsupported_source_schema")?;
    let mut rows = statement.query([]).map_err(|_| "source_content_failed")?;
    while let Some(row) = rows.next().map_err(|_| "source_content_failed")? {
        let text = |index: usize| -> Result<Option<String>, String> {
            row.get::<_, Option<String>>(index)
                .map(label)
                .map_err(|_| "source_content_failed".into())
        };
        let number = |index: usize| -> Result<Option<i64>, String> {
            row.get::<_, Option<i64>>(index)
                .map_err(|_| "source_content_failed".into())
        };
        let Some(id) = text(0)? else { continue };
        let (nickname, remark) = (text(1)?, text(2)?);
        let sort = if remark.is_some() { text(7)? } else { text(6)? };
        let mut contact = Contact {
            kind: kind(&id, number(4)?, number(5)?.is_some_and(|flag| flag != 0)),
            alias: text(3)?,
            sort: String::new(),
            owner: None,
            announcement: None,
            members: None,
            nickname: nickname.clone(),
            remark: remark.clone(),
            id: id.clone(),
        };
        contact.sort = sort.as_deref().unwrap_or(contact.name()).to_lowercase();
        book.labels.insert(id, (nickname, remark));
        book.contacts.push(contact);
        if book.contacts.len() > MAX_CONTACT_ROWS {
            return Err("source_record_too_large".into());
        }
    }
    let friends: HashSet<String> = book
        .contacts
        .iter()
        .filter(|contact| contact.kind == ContactKind::Friend)
        .map(|contact| contact.id.clone())
        .collect();
    let granted = |id: &str| grants.is_empty() || grants.contains(&conversation(id));
    for contact in book
        .contacts
        .iter_mut()
        .filter(|contact| contact.kind == ContactKind::Group)
    {
        let Some(room) = rooms.remove(&contact.id) else {
            continue;
        };
        contact.owner = room.owner;
        contact.announcement = announcements.remove(&contact.id);
        let Some(members) = room.members else {
            continue;
        };
        contact.members = Some(members.len());
        let stored = granted(&contact.id);
        for (member, member_name) in members {
            if let Some(name) = &member_name {
                book.member_names
                    .entry(contact.id.clone())
                    .or_default()
                    .insert(member.clone(), name.clone());
            }
            if stored {
                let (nickname, remark) = book.labels.get(&member).cloned().unwrap_or_default();
                book.members.push(GroupMember {
                    group: contact.id.clone(),
                    friend: friends.contains(&member),
                    member,
                    member_name,
                    nickname,
                    remark,
                });
            }
        }
        if book.members.len() > MAX_CONTACT_ROWS {
            return Err("source_record_too_large".into());
        }
    }
    book.contacts.retain(|contact| granted(&contact.id));
    Ok(book)
}

impl ContactBook {
    /// Digest of everything the store keeps, so an unchanged list is never sent again.
    pub fn version(&self) -> Result<String, String> {
        let mut digest = Sha256::new();
        for contact in &self.contacts {
            digest.update(serde_json::to_vec(contact).map_err(|_| "source_content_failed")?);
        }
        for member in &self.members {
            digest.update(serde_json::to_vec(member).map_err(|_| "source_content_failed")?);
        }
        Ok(format!("{:x}", digest.finalize()))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ContactCursor {
    query: String,
    kind: String,
    sort: String,
    id: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MemberCursor {
    conversation: String,
    position: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ConversationCursor {
    query: String,
    time: f64,
    conversation: String,
}

fn optional<'a>(p: &'a Value, key: &str) -> Result<Option<&'a str>, Error> {
    match p.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if !text.is_empty() && text.len() <= 8192 => Ok(Some(text)),
        _ => Err(Error::Record),
    }
}
fn cursor<T: serde::de::DeserializeOwned>(p: &Value) -> Result<Option<T>, Error> {
    optional(p, "cursor")?
        .map(|text| serde_json::from_str(text).map_err(|_| Error::Record))
        .transpose()
}
fn kind_filter(p: &Value) -> Result<Option<&str>, Error> {
    let kind = optional(p, "kind")?;
    match kind {
        None | Some("friend" | "group" | "official" | "other") => Ok(kind),
        _ => Err(Error::Record),
    }
}
/// Binds a cursor to its filters, so it cannot continue a different list.
fn filter_digest(account: &str, kind: Option<&str>, search: Option<&str>) -> String {
    format!(
        "{:x}",
        Sha256::digest(json!([account, kind, search]).to_string())
    )
}
fn encoded(value: &impl Serialize) -> Result<Value, Error> {
    serde_json::to_string(value)
        .map(Value::String)
        .map_err(|_| Error::Record)
}

impl Store {
    /// Returns the digest of the stored contact list, or None before the first complete read.
    pub fn contacts_version(&self, account: &str) -> Result<Option<String>, Error> {
        Ok(self
            .db
            .query_row(
                "SELECT version FROM wechat_contact_versions WHERE account=?1",
                [account],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Replaces the contact list of one account in a single transaction.
    pub fn replace_contacts(
        &mut self,
        account: &str,
        version: &str,
        contacts: &[Contact],
        members: &[GroupMember],
    ) -> Result<(), Error> {
        if account.is_empty() || version.is_empty() {
            return Err(Error::Record);
        }
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM wechat_contacts WHERE account=?1", [account])?;
        tx.execute(
            "DELETE FROM wechat_group_members WHERE account=?1",
            [account],
        )?;
        {
            let mut insert = tx.prepare("INSERT INTO wechat_contacts(account,id,conversation,kind,sort,search,payload) VALUES(?1,?2,?3,?4,?5,?6,?7)")?;
            for contact in contacts {
                let search = [
                    Some(contact.id.as_str()),
                    contact.nickname.as_deref(),
                    contact.remark.as_deref(),
                    contact.alias.as_deref(),
                    Some(contact.sort.as_str()),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n")
                .to_lowercase();
                insert.execute(params![
                    account,
                    contact.id,
                    conversation(&contact.id),
                    contact.kind.name(),
                    contact.sort,
                    search,
                    serde_json::to_string(contact).map_err(|_| Error::Record)?
                ])?;
            }
            let mut insert = tx.prepare("INSERT INTO wechat_group_members(account,conversation,position,member,payload) VALUES(?1,?2,?3,?4,?5)")?;
            for (position, member) in members.iter().enumerate() {
                insert.execute(params![
                    account,
                    conversation(&member.group),
                    position as i64,
                    member.member,
                    serde_json::to_string(member).map_err(|_| Error::Record)?
                ])?;
            }
        }
        tx.execute("INSERT INTO wechat_contact_versions(account,version) VALUES(?1,?2) ON CONFLICT(account) DO UPDATE SET version=excluded.version",params![account,version])?;
        tx.commit()?;
        Ok(())
    }

    /// Pages friends, groups and other entries by kind, spelling and native name inside the grants.
    pub fn list_contacts(
        &self,
        account: &str,
        grants: &[String],
        p: &Value,
        limit: u32,
    ) -> Result<Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let kind = kind_filter(p)?;
        let search = optional(p, "search")?.map(str::to_lowercase);
        let query = filter_digest(account, kind, search.as_deref());
        let after: Option<ContactCursor> = cursor(p)?;
        if after.as_ref().is_some_and(|after| after.query != query) {
            return Err(Error::Scope);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let mut counts = json!({"friend":0,"group":0,"official":0,"other":0});
        let mut statement = self.db.prepare("SELECT kind,count(*) FROM wechat_contacts WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2))) GROUP BY kind")?;
        for row in statement.query_map(params![account, grant], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })? {
            let (kind, count) = row?;
            counts[kind] = json!(count);
        }
        let mut statement = self.db.prepare("SELECT payload,sort FROM wechat_contacts WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2))) AND (?3 IS NULL OR kind=?3) AND (?4 IS NULL OR instr(search,?4)>0) AND (?5 IS NULL OR (kind,sort,id)>(?5,?6,?7)) ORDER BY kind,sort,id LIMIT ?8")?;
        let mut rows = statement.query(params![
            account,
            grant,
            kind,
            search,
            after.as_ref().map(|after| &after.kind),
            after.as_ref().map(|after| &after.sort),
            after.as_ref().map(|after| &after.id),
            limit + 1
        ])?;
        let mut items: Vec<Value> = Vec::new();
        let mut last = None;
        let mut bytes = 0;
        let mut next = Value::Null;
        while let Some(row) = rows.next()? {
            let contact: Contact =
                serde_json::from_str(&row.get::<_, String>(0)?).map_err(|_| Error::Record)?;
            let item = contact_view(&contact);
            bytes += item.to_string().len() + 1;
            if items.len() == limit as usize || (bytes > PAGE_BYTES && !items.is_empty()) {
                next = encoded(&last)?;
                break;
            }
            last = Some(ContactCursor {
                query: query.clone(),
                kind: contact.kind.name().into(),
                sort: row.get(1)?,
                id: contact.id,
            });
            items.push(item);
        }
        Ok(
            json!({"items":items,"nextCursor":next,"counts":counts,"version":self.contacts_version(account)?}),
        )
    }

    fn contact_of(&self, account: &str, conversation: &str) -> Result<Option<Contact>, Error> {
        self.db
            .query_row(
                "SELECT payload FROM wechat_contacts WHERE account=?1 AND conversation=?2",
                params![account, conversation],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .map(|payload| serde_json::from_str(&payload).map_err(|_| Error::Record))
            .transpose()
    }

    /// Returns group facts and one page of members, or a null group for any other conversation.
    pub fn group(
        &self,
        account: &str,
        grants: &[String],
        p: &Value,
        limit: u32,
    ) -> Result<Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let conversation = optional(p, "conversationId")?.ok_or(Error::Record)?;
        if !grants.is_empty() && !grants.iter().any(|grant| grant == conversation) {
            return Err(Error::Scope);
        }
        let after: Option<MemberCursor> = cursor(p)?;
        if after
            .as_ref()
            .is_some_and(|after| after.conversation != conversation)
        {
            return Err(Error::Scope);
        }
        let Some(contact) = self
            .contact_of(account, conversation)?
            .filter(|contact| contact.kind == ContactKind::Group)
        else {
            return Ok(json!({"group":null,"members":[],"nextCursor":null}));
        };
        let member = |payload: String| -> Result<GroupMember, Error> {
            serde_json::from_str(&payload).map_err(|_| Error::Record)
        };
        let owner = contact
            .owner
            .as_ref()
            .map(|owner| {
                self.db
                    .query_row(
                        "SELECT payload FROM wechat_group_members WHERE account=?1 AND conversation=?2 AND member=?3 LIMIT 1",
                        params![account, conversation, owner],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
            })
            .transpose()?
            .flatten()
            .map(member)
            .transpose()?;
        let mut group = contact_view(&contact);
        group["ownerId"] = json!(contact.owner);
        group["ownerName"] = json!(owner.as_ref().map(member_name));
        group["announcement"] = json!(contact.announcement);
        let mut statement = self.db.prepare("SELECT position,payload FROM wechat_group_members WHERE account=?1 AND conversation=?2 AND position>?3 ORDER BY position LIMIT ?4")?;
        let mut rows = statement.query(params![
            account,
            conversation,
            after.map_or(-1, |after| after.position),
            limit + 1
        ])?;
        let mut members: Vec<Value> = Vec::new();
        let mut last = 0;
        let mut bytes = group.to_string().len();
        let mut next = Value::Null;
        while let Some(row) = rows.next()? {
            let entry = member(row.get(1)?)?;
            let item = json!({"contactId":entry.member,"name":member_name(&entry),"memberName":entry.member_name,
                "nickname":entry.nickname,"remark":entry.remark,"friend":entry.friend,
                "owner":contact.owner.as_deref() == Some(entry.member.as_str())});
            bytes += item.to_string().len() + 1;
            if members.len() == limit as usize || (bytes > PAGE_BYTES && !members.is_empty()) {
                next = encoded(&MemberCursor {
                    conversation: conversation.into(),
                    position: last,
                })?;
                break;
            }
            last = row.get(0)?;
            members.push(item);
        }
        Ok(json!({"group":group,"members":members,"nextCursor":next}))
    }

    /// Pages conversations by their newest message, with that message and the contact facts.
    pub fn recent_conversations(
        &self,
        account: &str,
        grants: &[String],
        p: &Value,
        limit: u32,
    ) -> Result<Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let kind = kind_filter(p)?;
        let search = optional(p, "search")?.map(str::to_lowercase);
        let query = filter_digest(account, kind, search.as_deref());
        let after: Option<ConversationCursor> = cursor(p)?;
        if after.as_ref().is_some_and(|after| after.query != query) {
            return Err(Error::Scope);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let mut statement = self.db.prepare("WITH latest AS (SELECT json_extract(payload,'$.conversation') AS conversation,max(julianday(json_extract(payload,'$.occurred_at'))) AS time FROM messages WHERE json_extract(payload,'$.account')=?1 GROUP BY json_extract(payload,'$.conversation')) SELECT conversation,time FROM latest WHERE (?2='[]' OR conversation IN (SELECT value FROM json_each(?2))) AND (?3 IS NULL OR time<?3 OR (time=?3 AND conversation>?4)) ORDER BY time DESC,conversation")?;
        let mut newest = self.db.prepare("SELECT id,payload,revision FROM messages WHERE json_extract(payload,'$.account')=?1 AND json_extract(payload,'$.conversation')=?2 ORDER BY julianday(json_extract(payload,'$.occurred_at')) DESC,id DESC LIMIT 1")?;
        let mut rows = statement.query(params![
            account,
            grant,
            after.as_ref().map(|after| after.time),
            after.as_ref().map(|after| &after.conversation)
        ])?;
        let mut items: Vec<Value> = Vec::new();
        let mut last = None;
        let mut bytes = 0;
        let mut next = Value::Null;
        while let Some(row) = rows.next()? {
            let conversation: String = row.get(0)?;
            let time: f64 = row.get(1)?;
            let contact = self.contact_of(account, &conversation)?;
            if kind.is_some() && contact.as_ref().map(|contact| contact.kind.name()) != kind {
                continue;
            }
            let mut message = newest
                .query_row(params![account, conversation], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(Error::from)
                .and_then(|(id, payload, revision)| {
                    crate::query_page::message_view(&id, &payload, revision)
                })?;
            self.enrich_names(&mut message)?;
            self.enrich_media(&mut message)?;
            let name = contact
                .as_ref()
                .map(|contact| contact.name().to_owned())
                .or_else(|| message["conversationName"].as_str().map(str::to_owned));
            if search.as_ref().is_some_and(|search| {
                !name
                    .as_ref()
                    .is_some_and(|name| name.to_lowercase().contains(search))
                    && !contact.as_ref().is_some_and(|contact| {
                        [&contact.nickname, &contact.alias]
                            .into_iter()
                            .flatten()
                            .any(|text| text.to_lowercase().contains(search))
                            || contact.sort.contains(search)
                    })
            }) {
                continue;
            }
            let item = json!({"conversationId":conversation,"conversationName":name,
                "kind":contact.as_ref().map(|contact| contact.kind),
                "memberCount":contact.as_ref().and_then(|contact| contact.members),"lastMessage":message});
            bytes += item.to_string().len() + 1;
            if items.len() == limit as usize || (bytes > PAGE_BYTES && !items.is_empty()) {
                next = encoded(&last)?;
                break;
            }
            last = Some(ConversationCursor {
                query: query.clone(),
                time,
                conversation,
            });
            items.push(item);
        }
        Ok(json!({"items":items,"nextCursor":next}))
    }

    /// Returns values that change with every stored message change, newly readable attachment or contact list.
    pub fn change_marker(&self, account: &str) -> Result<Value, Error> {
        let messages: i64 = self.db.query_row(
            "SELECT coalesce((SELECT offset FROM journal WHERE account=?1 ORDER BY offset DESC LIMIT 1),0)+(SELECT count(*) FROM media WHERE account=?1 AND state='available')",
            [account],
            |row| row.get(0),
        )?;
        Ok(json!({"messages":messages.to_string(),"contacts":self.contacts_version(account)?}))
    }
}

fn member_name(member: &GroupMember) -> &str {
    member
        .remark
        .as_deref()
        .or(member.member_name.as_deref())
        .or(member.nickname.as_deref())
        .unwrap_or(&member.member)
}

fn contact_view(contact: &Contact) -> Value {
    json!({"contactId":contact.id,"conversationId":conversation(&contact.id),"kind":contact.kind,"name":contact.name(),
        "nickname":contact.nickname,"remark":contact.remark,"alias":contact.alias,"memberCount":contact.members})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(number: u8, bytes: &[u8]) -> Vec<u8> {
        let mut out = vec![number << 3 | 2, bytes.len() as u8];
        out.extend_from_slice(bytes);
        out
    }

    #[test]
    fn decodes_group_members_and_refuses_truncated_lists() {
        let mut first = field(1, b"wxid_one");
        first.extend(field(2, "群里的小一".as_bytes()));
        first.extend([3 << 3, 0x81, 0x01]);
        let mut list = field(1, &first);
        list.extend(field(1, &field(1, b"wxid_two")));
        list.extend([5 << 3, 0xf4, 0x03]);
        assert_eq!(
            group_members(&list).unwrap(),
            vec![
                ("wxid_one".into(), Some("群里的小一".into())),
                ("wxid_two".into(), None)
            ]
        );
        assert!(group_members(&list[..list.len() - 1]).is_none());
        assert!(group_members(&[0x0a, 0xff, 0x01]).is_none());
        assert!(group_members(&[0x0b]).is_none());
        assert_eq!(group_members(&[]).unwrap(), vec![]);
    }

    #[test]
    fn separates_friends_from_groups_official_accounts_and_strangers() {
        assert_eq!(kind("wxid_a", Some(1), false), ContactKind::Friend);
        assert_eq!(kind("wxid_a", None, false), ContactKind::Friend);
        assert_eq!(kind("wxid_a", Some(1), true), ContactKind::Other);
        assert_eq!(kind("wxid_a", Some(3), false), ContactKind::Other);
        assert_eq!(kind("filehelper", Some(1), false), ContactKind::Other);
        assert_eq!(kind("7@chatroom", Some(2), false), ContactKind::Group);
        assert_eq!(kind("gh_news", Some(1), false), ContactKind::Official);
    }
}
