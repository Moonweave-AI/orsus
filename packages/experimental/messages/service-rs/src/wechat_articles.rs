//! Scope and normalization for delivered WeChat public-account article cards.
use crate::wechat::ScanProgress;
use crate::{Error, Store};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
use url::Url;
use zeroize::Zeroizing;

const HOST: &str = "mp.weixin.qq.com";
const MAX_PAGE_BYTES: usize = 900_000;

/// One article from a delivered subscription card. Its body is served by the article origin.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Article {
    pub publisher: String,
    pub publisher_name: Option<String>,
    pub title: String,
    pub url: String,
    pub digest: Option<String>,
    pub received_at: i64,
    pub published_at: Option<i64>,
}

pub(crate) fn publisher_id(value: &str) -> bool {
    value.strip_prefix("gh_").is_some_and(|id| {
        (1..=80).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    })
}

pub(crate) fn conversation(publisher: &str) -> String {
    format!("Msg_{:x}", md5::compute(publisher.as_bytes()))
}

fn canonical_url(raw: &str) -> Option<String> {
    if raw.len() > 4096 {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str() != Some(HOST)
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let path = url.path();
    if let Some(token) = path.strip_prefix("/s/") {
        let token = token.strip_suffix('/').unwrap_or(token);
        if (8..=64).contains(&token.len())
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Some(format!("https://{HOST}/s/{token}"));
        }
        return None;
    }
    if path != "/s" {
        return None;
    }
    let mut canonical = Url::parse(&format!("https://{HOST}/s")).ok()?;
    for key in ["__biz", "mid", "idx", "sn"] {
        let mut values = url.query_pairs().filter(|(name, _)| name == key);
        let (_, value) = values.next()?;
        let valid = match key {
            "__biz" => {
                let core = value.trim_end_matches('=');
                (6..=40).contains(&core.len())
                    && value.len() - core.len() <= 2
                    && core
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"+/_-".contains(&c))
            }
            "mid" | "idx" => {
                let max = if key == "mid" { 20 } else { 4 };
                (1..=max).contains(&value.len())
                    && !value.starts_with('0')
                    && value.bytes().all(|b| b.is_ascii_digit())
            }
            "sn" => {
                value.len() == 32
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            }
            _ => false,
        };
        if !valid || values.next().is_some() {
            return None;
        }
        canonical.query_pairs_mut().append_pair(key, &value);
    }
    Some(canonical.to_string())
}

fn bounded_text(value: &str, limit: usize) -> Option<String> {
    let value = value.trim();
    (!value.is_empty() && value.len() <= limit && !value.contains('\0')).then(|| value.to_owned())
}

fn timestamp(value: i64) -> bool {
    (1..=253_402_300_799).contains(&value)
}

impl Article {
    fn id(&self, account: &str, source: Option<&str>) -> Result<String, Error> {
        let key = serde_json::to_vec(&(
            "wechat-article-v1",
            account,
            source,
            &self.publisher,
            &self.url,
        ))
        .map_err(|_| Error::Record)?;
        Ok(format!("{:x}", Sha256::digest(key)))
    }

    fn valid(&self) -> bool {
        publisher_id(&self.publisher)
            && canonical_url(&self.url).as_deref() == Some(&self.url)
            && bounded_text(&self.title, 2048).is_some()
            && self
                .publisher_name
                .as_deref()
                .is_none_or(|value| bounded_text(value, 512).is_some())
            && self
                .digest
                .as_deref()
                .is_none_or(|value| bounded_text(value, 4096).is_some())
            && timestamp(self.received_at)
            && self.published_at.is_none_or(timestamp)
    }
}

fn child<'a, 'input>(
    node: roxmltree::Node<'a, 'input>,
    name: &str,
) -> Option<roxmltree::Node<'a, 'input>> {
    node.children().find(|child| child.has_tag_name(name))
}

/// Projects only article items in a delivered BizMessage card whose publisher was resolved by the reader.
pub(crate) fn parse(
    xml: &str,
    publisher: &str,
    name: Option<&str>,
    received_at: i64,
) -> Vec<Article> {
    if !publisher_id(publisher) || !timestamp(received_at) {
        return Vec::new();
    }
    let Ok(document) = roxmltree::Document::parse(xml.trim()) else {
        return Vec::new();
    };
    let root = document.root_element();
    if !root.has_tag_name("msg") {
        return Vec::new();
    }
    let reader = child(root, "appmsg")
        .and_then(|app| child(app, "mmreader"))
        .or_else(|| child(root, "mmreader"));
    let Some(category) = reader.and_then(|reader| child(reader, "category")) else {
        return Vec::new();
    };
    category
        .children()
        .filter(|item| item.has_tag_name("item"))
        .filter_map(|item| {
            let field = |name| {
                child(item, name)
                    .and_then(|node| node.text())
                    .map(str::trim)
            };
            Some(Article {
                publisher: publisher.into(),
                publisher_name: name.and_then(|value| bounded_text(value, 512)),
                title: bounded_text(field("title")?, 2048)?,
                url: canonical_url(field("url")?)?,
                digest: field("digest").and_then(|value| bounded_text(value, 4096)),
                received_at,
                published_at: field("pub_time")
                    .and_then(|value| value.parse().ok())
                    .filter(|value| timestamp(*value)),
            })
        })
        .collect()
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    scope: String,
    received_at: i64,
    id: String,
}

pub(crate) fn source_key(source: &str, root: &Path) -> String {
    let mut hash = Sha256::new();
    hash.update(source.as_bytes());
    hash.update([0]);
    hash.update(root.as_os_str().as_encoded_bytes());
    format!("{:x}", hash.finalize())
}

impl Store {
    pub(crate) fn reconcile_wechat_article_fence(&mut self, account: &str) -> Result<(), Error> {
        let Some(articles) = self.articles.as_mut() else {
            return Ok(());
        };
        let consumer = format!(
            "wechat-article-retention:{:x}",
            Sha256::digest(account.as_bytes())
        );
        self.db.execute(
            "INSERT OR IGNORE INTO consumers(id,account,epoch,enabled) VALUES (?1,?2,?3,0)",
            params![consumer, account, uuid::Uuid::new_v4().to_string()],
        )?;
        let epoch: String = self.db.query_row(
            "SELECT epoch FROM consumers WHERE id=?1 AND account=?2 AND enabled=0",
            params![consumer, account],
            |row| row.get(0),
        )?;
        articles.reconcile(account, &epoch)
    }

    /// Resolve only a running authorized capture source whose reader confirmed BizMessage coverage.
    pub(crate) fn wechat_article_source(
        &self,
        account: &str,
        source: &str,
    ) -> Result<Option<String>, Error> {
        let Some(articles) = &self.articles else {
            return Ok(None);
        };
        let root: Option<String> = self.db.query_row("SELECT json_extract(config,'$.scan.root') FROM capture_sources WHERE id=?1 AND enabled=1 AND json_extract(config,'$.scan.account')=?2 AND json_extract(status,'$.state') IN ('waiting','scanning')",
            params![source, account], |row| row.get(0)).optional()?;
        Ok(root
            .and_then(|root| std::fs::canonicalize(root).ok())
            .map(|root| source_key(source, &root))
            .filter(|key| articles.ready.contains(key)))
    }
}

pub(crate) struct ArticleStore {
    db: Connection,
    ready: HashSet<String>,
}

impl ArticleStore {
    pub(crate) fn synthetic() -> Result<Self, Error> {
        Self::initialize(Connection::open_in_memory()?)
    }

    pub(crate) fn encrypted(message_path: &Path, message_key: &[u8]) -> Result<Self, Error> {
        let mut hash = Sha256::new();
        hash.update(b"orsus:wechat-articles:sqlcipher:v1\0");
        hash.update(message_key);
        let key = Zeroizing::new(<[u8; 32]>::from(hash.finalize()));
        let path = message_path.with_extension("wechat-articles.sqlite3");
        Self::initialize(Store::encrypted_connection(&path, key.as_ref())?)
    }

    fn initialize(db: Connection) -> Result<Self, Error> {
        const ARTICLE_SCHEMA_VERSION: i64 = 1;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if !(0..=ARTICLE_SCHEMA_VERSION).contains(&version) {
            return Err(Error::Schema);
        }
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS articles(account TEXT NOT NULL,source TEXT NOT NULL,conversation TEXT NOT NULL,article_id TEXT NOT NULL,suppression_id TEXT NOT NULL,received_at INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(account,source,article_id));
          CREATE INDEX IF NOT EXISTS articles_received ON articles(account,source,received_at DESC,article_id DESC);
          CREATE TABLE IF NOT EXISTS checkpoints(account TEXT NOT NULL,source TEXT NOT NULL,key TEXT NOT NULL,progress TEXT NOT NULL,PRIMARY KEY(account,source,key));
          CREATE TABLE IF NOT EXISTS deleted(suppression_id TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS scope_versions(account TEXT PRIMARY KEY, generation TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS deletion_fences(account TEXT PRIMARY KEY, epoch TEXT NOT NULL, pending_epoch TEXT);")?;
        db.pragma_update(None, "user_version", ARTICLE_SCHEMA_VERSION)?;
        db.execute_batch("COMMIT")?;
        Ok(Self {
            db,
            ready: HashSet::new(),
        })
    }

    pub(crate) fn set_ready(&mut self, source: &str, ready: bool) {
        if ready {
            self.ready.insert(source.to_owned());
        } else {
            self.ready.remove(source);
        }
    }

    pub(crate) fn progress(
        &self,
        account: &str,
        source: &str,
    ) -> Result<HashMap<String, ScanProgress>, Error> {
        let mut stmt = self
            .db
            .prepare("SELECT key,progress FROM checkpoints WHERE account=?1 AND source=?2")?;
        let mut rows = stmt.query(params![account, source])?;
        let mut checkpoints = HashMap::new();
        while let Some(row) = rows.next()? {
            let raw: String = row.get(1)?;
            checkpoints.insert(
                row.get(0)?,
                serde_json::from_str(&raw).map_err(|_| Error::Record)?,
            );
        }
        Ok(checkpoints)
    }

    pub(crate) fn save_progress(
        &self,
        account: &str,
        source: &str,
        key: &str,
        progress: &ScanProgress,
    ) -> Result<(), Error> {
        let raw = serde_json::to_string(progress).map_err(|_| Error::Record)?;
        self.db.execute("INSERT INTO checkpoints VALUES (?1,?2,?3,?4) ON CONFLICT(account,source,key) DO UPDATE SET progress=excluded.progress",
            params![account, source, key, raw])?;
        Ok(())
    }

    pub(crate) fn generation(&self, account: &str) -> Result<Option<String>, Error> {
        Ok(self
            .db
            .query_row(
                "SELECT generation FROM scope_versions WHERE account=?1",
                [account],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub(crate) fn has_fence(&self, account: &str) -> Result<bool, Error> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM deletion_fences WHERE account=?1)",
            [account],
            |row| row.get(0),
        )?)
    }

    fn reconcile(&mut self, account: &str, epoch: &str) -> Result<(), Error> {
        let tx = self.db.transaction()?;
        let fence: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT epoch,pending_epoch FROM deletion_fences WHERE account=?1",
                [account],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if matches!(&fence, Some((prior, None)) if prior == epoch) {
            return Ok(());
        }
        if !fence
            .is_some_and(|(prior, pending)| prior == epoch || pending.as_deref() == Some(epoch))
        {
            Self::delete_scoped(&tx, account, "[]")?;
        }
        tx.execute("INSERT INTO deletion_fences VALUES (?1,?2,NULL) ON CONFLICT(account) DO UPDATE SET epoch=excluded.epoch,pending_epoch=NULL",
            params![account, epoch])?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn delete(
        &mut self,
        account: &str,
        grants: &str,
        next_epoch: &str,
    ) -> Result<(), Error> {
        let tx = self.db.transaction()?;
        Self::delete_scoped(&tx, account, grants)?;
        tx.execute(
            "UPDATE deletion_fences SET pending_epoch=?2 WHERE account=?1",
            params![account, next_epoch],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn delete_scoped(tx: &Transaction<'_>, account: &str, grants: &str) -> Result<(), Error> {
        tx.execute("INSERT OR IGNORE INTO deleted SELECT suppression_id FROM articles WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",
            params![account, grants])?;
        let removed = tx.execute("DELETE FROM articles WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",
            params![account, grants])?;
        if removed > 0 {
            tx.execute("INSERT INTO scope_versions VALUES (?1,?2) ON CONFLICT(account) DO UPDATE SET generation=excluded.generation",
                params![account, uuid::Uuid::new_v4().to_string()])?;
        }
        Ok(())
    }

    /// Stores article cards separately from chat records. Replaying a committed batch is idempotent.
    pub(crate) fn store_wechat_articles(
        &mut self,
        account: &str,
        source: &str,
        grants: &[String],
        articles: &[Article],
    ) -> Result<(), Error> {
        let tx = self.db.transaction()?;
        for article in articles {
            let conversation = conversation(&article.publisher);
            if !article.valid() || (!grants.is_empty() && !grants.contains(&conversation)) {
                return Err(Error::Scope);
            }
            let id = article.id(account, Some(source))?;
            let suppression = article.id(account, None)?;
            let deleted: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM deleted WHERE suppression_id=?)",
                [&suppression],
                |row| row.get(0),
            )?;
            if deleted {
                continue;
            }
            let payload = serde_json::to_string(article).map_err(|_| Error::Record)?;
            tx.execute("INSERT INTO articles VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(account,source,article_id) DO UPDATE SET received_at=excluded.received_at,payload=excluded.payload WHERE excluded.received_at>articles.received_at OR (excluded.received_at=articles.received_at AND excluded.payload<>articles.payload)",
                params![account, source, conversation, id, suppression, article.received_at, payload])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Reads one authorized source's newest delivered cards, optionally for one publisher.
    /// Cursors are bound to the source, account, grants, and publisher selection.
    pub(crate) fn query_wechat_articles(
        &self,
        account: &str,
        source: &str,
        grants: &[String],
        cursor: Option<&str>,
        limit: u32,
        publisher: Option<&str>,
    ) -> Result<Value, Error> {
        if !(1..=100).contains(&limit) {
            return Err(Error::Record);
        }
        let mut grants = grants.to_vec();
        grants.sort();
        grants.dedup();
        let selected_conversation = publisher.map(conversation);
        if selected_conversation
            .as_ref()
            .is_some_and(|selected| !grants.is_empty() && !grants.contains(selected))
        {
            return Err(Error::Scope);
        }
        let grant = serde_json::to_string(&grants).map_err(|_| Error::Record)?;
        let generation = self.generation(account)?;
        let scope_input = match publisher {
            Some(publisher) => {
                serde_json::to_vec(&(account, source, &grants, &generation, publisher))
            }
            None => serde_json::to_vec(&(account, source, &grants, &generation)),
        }
        .map_err(|_| Error::Record)?;
        let scope = format!("{:x}", Sha256::digest(scope_input));
        let cursor: Option<Cursor> = cursor
            .map(|value| {
                if value.len() > 512 {
                    return Err(Error::Record);
                }
                serde_json::from_str(value).map_err(|_| Error::Record)
            })
            .transpose()?;
        if cursor.as_ref().is_some_and(|value| {
            value.scope != scope
                || !timestamp(value.received_at)
                || value.id.len() != 64
                || !value.id.bytes().all(|c| c.is_ascii_hexdigit())
        }) {
            return Err(Error::Scope);
        }
        let mut stmt = self.db.prepare("SELECT article_id,received_at,payload FROM articles WHERE account=?1 AND source=?2
            AND (?3='[]' OR conversation IN (SELECT value FROM json_each(?3)))
            AND (?7 IS NULL OR (conversation=?7 AND json_extract(payload,'$.publisher')=?8))
            AND (?4 IS NULL OR (received_at,article_id)<(?4,?5)) ORDER BY received_at DESC,article_id DESC LIMIT ?6")?;
        let mut rows = stmt.query(params![
            account,
            source,
            grant,
            cursor.as_ref().map(|c| c.received_at),
            cursor.as_ref().map(|c| &c.id),
            limit + 1,
            selected_conversation,
            publisher,
        ])?;
        let mut items = Vec::new();
        let mut bytes = 0;
        let mut last = None;
        let mut next = None;
        while let Some(row) = rows.next()? {
            let payload: String = row.get(2)?;
            bytes += payload.len() + 128;
            if items.len() == limit as usize || bytes > MAX_PAGE_BYTES {
                next = last
                    .map(|value| serde_json::to_string(&value).map_err(|_| Error::Record))
                    .transpose()?;
                break;
            }
            let id: String = row.get(0)?;
            let article: Article = serde_json::from_str(&payload).map_err(|_| Error::Record)?;
            if !article.valid() || article.id(account, Some(source))? != id {
                return Err(Error::Record);
            }
            items.push(json!({"id":id,"article":article}));
            last = Some(Cursor {
                scope: scope.clone(),
                received_at: row.get(1)?,
                id,
            });
        }
        Ok(
            json!({"accountId":account,"sourceKey":source,"generation":generation,"items":items,"nextCursor":next}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Message;

    const CARD: &str = r#"<msg><appmsg><mmreader><category>
      <item><title><![CDATA[Publisher & city]]></title><url><![CDATA[https://mp.weixin.qq.com/s/Article_123?scene=1&uin=secret]]></url><digest>First paragraph</digest><pub_time>1700000000</pub_time></item>
      <item><title>Second article</title><url>http://mp.weixin.qq.com/s?mid=12&amp;__biz=abcDeF%3D&amp;idx=2&amp;sn=1234567890abcdef1234567890abcdef&amp;scene=1</url></item>
      <item><title>Other origin</title><url>https://example.test/s/Article_123</url></item>
      <item><title>Wrong scheme</title><url>ftp://mp.weixin.qq.com/s/Article_123</url></item>
      <item><title>Duplicate parameter</title><url>https://mp.weixin.qq.com/s?mid=12&amp;mid=13&amp;__biz=abcDeF&amp;idx=2&amp;sn=1234567890abcdef1234567890abcdef</url></item>
    </category></mmreader></appmsg></msg>"#;

    #[test]
    fn delivered_articles_parse_card_fields_without_tracking_or_link_preview() {
        let cards = parse(CARD, "gh_example", Some("City News"), 1_700_000_100);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].publisher, "gh_example");
        assert_eq!(cards[0].publisher_name.as_deref(), Some("City News"));
        assert_eq!(cards[0].title, "Publisher & city");
        assert_eq!(cards[0].digest.as_deref(), Some("First paragraph"));
        assert_eq!(cards[0].received_at, 1_700_000_100);
        assert_eq!(cards[0].published_at, Some(1_700_000_000));
        assert_eq!(cards[0].url, "https://mp.weixin.qq.com/s/Article_123");
        assert_eq!(cards[1].url, "https://mp.weixin.qq.com/s?__biz=abcDeF%3D&mid=12&idx=2&sn=1234567890abcdef1234567890abcdef");
        assert_eq!(cards[1].published_at, None);
        assert!(parse(CARD, "contact42", None, 1_700_000_100).is_empty());
        assert!(parse("<msg><appmsg><type>5</type><url>https://mp.weixin.qq.com/s/Article_123</url></appmsg></msg>", "gh_example", None, 1_700_000_100).is_empty());
    }

    #[test]
    fn delivered_articles_bind_cursor_and_deletion_to_account_source_and_grants() {
        let mut store = ArticleStore::synthetic().unwrap();
        let cards = parse(CARD, "gh_example", None, 1_700_000_100);
        let other = parse(CARD, "gh_other", None, 1_700_000_200);
        assert!(matches!(
            store.store_wechat_articles("a", "root1", &[conversation("gh_other")], &cards),
            Err(Error::Scope)
        ));
        store
            .store_wechat_articles("a", "root1", &[], &cards)
            .unwrap();
        store
            .store_wechat_articles("a", "root1", &[], &cards)
            .unwrap();
        store
            .store_wechat_articles("a", "root1", &[], &other)
            .unwrap();
        store
            .store_wechat_articles("a", "root2", &[], &other)
            .unwrap();
        store
            .store_wechat_articles("b", "root1", &[], &other)
            .unwrap();
        let grants = vec![conversation("gh_example")];
        let first = store
            .query_wechat_articles("a", "root1", &grants, None, 1, None)
            .unwrap();
        assert_eq!(first["items"].as_array().unwrap().len(), 1);
        let cursor = first["nextCursor"].as_str().unwrap();
        let second = store
            .query_wechat_articles("a", "root1", &grants, Some(cursor), 1, None)
            .unwrap();
        assert_ne!(first["items"][0]["id"], second["items"][0]["id"]);
        assert!(second["nextCursor"].is_null());
        for (account, source, grants) in [
            ("b", "root1", grants.as_slice()),
            ("a", "root2", grants.as_slice()),
            ("a", "root1", &[]),
        ] {
            assert!(matches!(
                store.query_wechat_articles(account, source, grants, Some(cursor), 1, None),
                Err(Error::Scope)
            ));
        }
        let version_before = store.generation("a").unwrap();
        store
            .delete("a", &serde_json::to_string(&grants).unwrap(), "next-epoch")
            .unwrap();
        assert_ne!(store.generation("a").unwrap(), version_before);
        assert!(store.generation("b").unwrap().is_none());
        assert!(matches!(
            store.query_wechat_articles("a", "root1", &grants, Some(cursor), 1, None),
            Err(Error::Scope)
        ));
        store
            .store_wechat_articles("a", "root1", &[], &cards)
            .unwrap();
        let remaining = store
            .query_wechat_articles("a", "root1", &[], None, 100, None)
            .unwrap();
        assert_eq!(remaining["items"].as_array().unwrap().len(), 2);
        assert_eq!(remaining["items"][0]["article"]["publisher"], "gh_other");
        store
            .store_wechat_articles("a", "renamed-root", &[], &cards)
            .unwrap();
        assert!(store
            .query_wechat_articles("a", "renamed-root", &[], None, 10, None)
            .unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn delivered_articles_reconcile_scoped_and_legacy_account_deletion_epochs() {
        let mut store = ArticleStore::synthetic().unwrap();
        let cards = parse(CARD, "gh_example", None, 1_700_000_100);
        let other = parse(CARD, "gh_other", None, 1_700_000_200);
        let grants = serde_json::to_string(&[conversation("gh_example")]).unwrap();
        store.reconcile("a", "initial").unwrap();
        store
            .store_wechat_articles("a", "root", &[], &cards)
            .unwrap();
        store
            .store_wechat_articles("a", "root", &[], &other)
            .unwrap();
        store.delete("a", &grants, "next").unwrap();
        store.reconcile("a", "next").unwrap();
        assert_eq!(
            store
                .query_wechat_articles("a", "root", &[], None, 10, None)
                .unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        store.reconcile("a", "older-runtime-rotated").unwrap();
        store
            .store_wechat_articles("a", "root", &[], &other)
            .unwrap();
        assert!(store
            .query_wechat_articles("a", "root", &[], None, 10, None)
            .unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn delivered_articles_use_an_independent_encrypted_database_and_leave_the_main_schema() {
        let home = tempfile::tempdir().unwrap();
        let main = home.path().join("messages.sqlite3");
        let sidecar = main.with_extension("wechat-articles.sqlite3");
        let key = [42; 32];
        let cards = parse(CARD, "gh_example", None, 1_700_000_100);
        let chat = Message {
            platform: "wechat".into(),
            account: "account".into(),
            conversation: "room".into(),
            native_id: "1".into(),
            sender: "friend".into(),
            text: "synthetic chat".into(),
            occurred_at: "2023-11-14T22:13:20Z".into(),
        };
        {
            let mut store =
                Store::open_encrypted(&main, &key, Store::lease(home.path()).unwrap()).unwrap();
            store
                .ingest("legacy-source", "account", "legacy-offset", &[chat])
                .unwrap();
            let articles = store.articles.as_mut().unwrap();
            articles
                .store_wechat_articles("account", "source-root", &[], &cards)
                .unwrap();
            articles
                .save_progress(
                    "account",
                    "source-root",
                    "salt/Msg_sample",
                    &ScanProgress {
                        after: 88,
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        assert!(Store::encrypted_connection(&sidecar, &key).is_err());
        let main_db = Store::encrypted_connection(&main, &key).unwrap();
        let version: i64 = main_db
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, crate::SCHEMA_VERSION);
        let table_exists: bool = main_db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name IN ('wechat_articles','articles','scope_versions'))", [], |row| row.get(0)).unwrap();
        assert!(!table_exists);
        let count: i64 = main_db
            .query_row("SELECT count(*) FROM journal", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        let cursor: String = main_db
            .query_row(
                "SELECT cursor FROM checkpoints WHERE source='legacy-source'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cursor, "legacy-offset");
        drop(main_db);
        let store = Store::open_encrypted(&main, &key, Store::lease(home.path()).unwrap()).unwrap();
        let articles = store.articles.as_ref().unwrap();
        assert_eq!(
            articles.progress("account", "source-root").unwrap()["salt/Msg_sample"].after,
            88
        );
        assert_eq!(
            articles
                .query_wechat_articles("account", "source-root", &[], None, 100, None)
                .unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        drop(store);

        std::fs::remove_file(&sidecar).unwrap();
        std::fs::write(&sidecar, b"unreadable sidecar fixture").unwrap();
        let store = Store::open_encrypted(&main, &key, Store::lease(home.path()).unwrap()).unwrap();
        assert!(store.articles.is_none());
        assert_eq!(store.account_totals("account").unwrap(), (1, 1));
    }
}
