//! Account-scoped keyset pages for durable source progress.
use crate::{Error, Store};
use rusqlite::params;
use serde_json::{json, Value};

impl Store {
    /// Reads a byte-bounded page inside one account and literal source prefix.
    pub fn source_checkpoint_page(
        &self,
        account: &str,
        prefix: &str,
        after: Option<&str>,
        limit: u32,
    ) -> Result<Value, Error> {
        if account.is_empty()
            || prefix.len() > 4096
            || after.is_some_and(|id| id.len() > 4096 || !id.starts_with(prefix))
            || limit == 0
            || limit > 1000
        {
            return Err(Error::Record);
        }
        let mut statement = self.db.prepare(
            "SELECT s.id,c.cursor FROM sources s LEFT JOIN checkpoints c ON c.source=s.id
             WHERE s.account=?1 AND substr(s.id,1,length(?2))=?2 AND s.id>?3
             ORDER BY s.id LIMIT ?4",
        )?;
        let mut rows = statement.query(params![account, prefix, after.unwrap_or(""), limit + 1])?;
        let mut items = Vec::new();
        let mut bytes = 0;
        let mut more = false;
        while let Some(row) = rows.next()? {
            if items.len() == limit as usize {
                more = true;
                break;
            }
            let item = json!({
                "sourceId": row.get::<_, String>(0)?,
                "accountId": account,
                "checkpoint": row.get::<_, Option<String>>(1)?,
            });
            let size = serde_json::to_vec(&item).map_err(|_| Error::Record)?.len() + 1;
            // Leave room for the cursor, response envelope and JSON-RPC fields.
            if bytes + size > 1_048_576 - 16384 {
                if items.is_empty() {
                    return Err(Error::Record);
                }
                more = true;
                break;
            }
            bytes += size;
            items.push(item);
        }
        let cursor = if more {
            items.last().and_then(|item| item["sourceId"].as_str())
        } else {
            None
        };
        Ok(json!({"sources":items,"hasMore":more,"nextCursor":cursor}))
    }
}
