#![cfg(feature = "native-test-fixtures")]
//! Live reading of invented encrypted WeChat databases: messages, friends, groups and members.
use orsus_message_store::{
    capture::{CaptureManager, SourceSpec},
    rpc,
    wechat::ScanConfig,
    wechat_contacts::conversation,
    Store,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const ACCOUNT: &str = "wxid_self_1a2b";
const GROUP: &str = "42@chatroom";

/// The fixture reader knows the keys of salts 1 and 2; every other salt has no saved access.
fn database(path: &Path, salt: u8) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(path).unwrap();
    let raw = format!(
        "x'{}{}'",
        format!("{:02x}", salt + 30).repeat(32),
        format!("{salt:02x}").repeat(16)
    );
    db.pragma_update(None, "key", raw).unwrap();
    db.pragma_update(None, "cipher_compatibility", 4).unwrap();
    db
}

fn field(number: u8, bytes: &[u8]) -> Vec<u8> {
    let mut out = vec![number << 3 | 2];
    let mut length = bytes.len();
    while length > 127 {
        out.push(length as u8 & 127 | 128);
        length >>= 7;
    }
    out.push(length as u8);
    out.extend_from_slice(bytes);
    out
}

fn members(list: &[(&str, &str)]) -> Vec<u8> {
    list.iter()
        .flat_map(|(id, name)| {
            let mut user = field(1, id.as_bytes());
            if !name.is_empty() {
                user.extend(field(2, name.as_bytes()));
            }
            field(1, &user)
        })
        .collect()
}

struct Source {
    _temp: tempfile::TempDir,
    root: PathBuf,
    chat: rusqlite::Connection,
    contacts: rusqlite::Connection,
}

fn source() -> Source {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join(ACCOUNT).join("db_storage");
    std::fs::create_dir_all(root.join("message")).unwrap();
    std::fs::create_dir_all(root.join("contact")).unwrap();
    std::fs::write(root.join("behavior"), "encrypted-wechat").unwrap();
    let chat = database(&root.join("message/message_0.db"), 1);
    chat.execute_batch("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id(rowid,user_name) VALUES(1,'wxid_self'),(2,'wxid_lin'),(3,'42@chatroom'),(4,'wxid_far');").unwrap();
    for name in ["wxid_lin", GROUP] {
        chat.execute_batch(&format!("CREATE TABLE {}(local_id INTEGER PRIMARY KEY,server_id INTEGER,real_sender_id INTEGER,message_content TEXT,create_time INTEGER,local_type INTEGER)", conversation(name))).unwrap();
    }
    let contacts = database(&root.join("contact/contact.db"), 2);
    contacts.execute_batch("CREATE TABLE contact(id INTEGER PRIMARY KEY,username TEXT,local_type INTEGER,alias TEXT,delete_flag INTEGER,remark TEXT,remark_quan_pin TEXT,nick_name TEXT,quan_pin TEXT);
        INSERT INTO contact(username,local_type,alias,delete_flag,remark,remark_quan_pin,nick_name,quan_pin) VALUES
        ('wxid_self',1,NULL,0,'','','我','wo'),('wxid_lin',1,'lin88',0,'林老师','linlaoshi','小林','xiaolin'),
        ('wxid_an',1,NULL,0,'','','安安','anan'),('wxid_far',3,NULL,0,'','','远方','yuanfang'),
        ('gh_paper',1,NULL,0,'','','日报','ribao'),('42@chatroom',2,NULL,0,'','','读书会','dushuhui');
        CREATE TABLE chat_room(id INTEGER PRIMARY KEY,username TEXT,owner TEXT,ext_buffer BLOB);
        CREATE TABLE chat_room_info_detail(room_id_ INTEGER,username_ TEXT,announcement_ TEXT);
        INSERT INTO chat_room_info_detail VALUES(1,'42@chatroom','周五见')").unwrap();
    contacts
        .execute(
            "INSERT INTO chat_room(username,owner,ext_buffer) VALUES(?1,'wxid_lin',?2)",
            rusqlite::params![
                GROUP,
                members(&[
                    ("wxid_lin", ""),
                    ("wxid_self", "我自己"),
                    ("wxid_far", "远远")
                ])
            ],
        )
        .unwrap();
    Source {
        _temp: temp,
        root,
        chat,
        contacts,
    }
}

impl Source {
    fn say(&self, chat: &str, id: i64, sender: i64, text: &str) {
        self.chat
            .execute(
                &format!(
                    "INSERT INTO {} VALUES(?1,?2,?3,?4,?5,1)",
                    conversation(chat)
                ),
                rusqlite::params![id, id + 1000, sender, text, 1_700_000_000 + id],
            )
            .unwrap();
    }

    fn spec(&self, conversations: Vec<String>) -> SourceSpec {
        let reader = PathBuf::from(env!("CARGO_BIN_EXE_capture-fixture"));
        SourceSpec {
            id: "live".into(),
            scan: ScanConfig {
                progress: Default::default(),
                contacts_version: None,
                unchanged: vec![],
                media: None,
                root: self.root.clone(),
                account: ACCOUNT.into(),
                conversations,
                max_text_bytes: 4096,
                batch_rows: 10,
                batch_bytes: 16384,
            },
            reader_sha256: format!("{:x}", Sha256::digest(std::fs::read(&reader).unwrap())),
            reader,
            // Only the file monitor can explain a second sweep within the test.
            interval_ms: 3_600_000,
            watch_interval_ms: Some(20),
            timeout_ms: 20_000,
            check_interval_ms: 10,
        }
    }
}

struct Live {
    store: Arc<Mutex<Store>>,
    capture: CaptureManager,
    grants: Vec<String>,
}

fn start(source: &Source, grants: Vec<String>) -> Live {
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(Path::new(":memory:")).unwrap(),
    ));
    let capture = CaptureManager::new(
        store.clone(),
        HashSet::from([ACCOUNT.to_owned()]),
        grants.clone(),
    )
    .unwrap();
    capture
        .control(
            "capture_apply",
            &json!({"sources":[{"enabled":true,"source":source.spec(grants.clone())}]}),
        )
        .unwrap();
    Live {
        store,
        capture,
        grants,
    }
}

impl Live {
    fn ask(&self, method: &str, mut params: Value) -> Value {
        params["method"] = json!(method);
        params["account"] = json!(ACCOUNT);
        params["limit"] = params.get("limit").cloned().unwrap_or(json!(50));
        let request =
            serde_json::to_vec(&json!({"jsonrpc":"2.0","id":1,"method":"query","params":params}))
                .unwrap();
        let (mut input, mut output) = (Vec::new(), Vec::new());
        orsus_message_store::write_frame(&mut input, &request, 1_048_576).unwrap();
        rpc::serve(
            &mut self.store.lock().unwrap(),
            HashSet::from([ACCOUNT.to_owned()]),
            self.grants.clone(),
            &mut input.as_slice(),
            &mut output,
            1_048_576,
        )
        .unwrap();
        let reply = orsus_message_store::read_frame(&mut output.as_slice(), 1_048_576)
            .unwrap()
            .unwrap();
        let reply: Value = serde_json::from_slice(&reply).unwrap();
        reply
            .get("result")
            .or(reply.get("error").and_then(|error| error.get("message")))
            .cloned()
            .unwrap()
    }

    fn until(&self, what: &str, mut ready: impl FnMut(&Self) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !ready(self) {
            assert!(Instant::now() < deadline, "not reached: {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn status(&self) -> Value {
        self.capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"].clone()
    }
}

fn names(page: &Value) -> Vec<&str> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

#[test]
fn new_messages_friends_and_group_changes_arrive_while_wechat_keeps_writing() {
    let source = source();
    source.say("wxid_lin", 1, 2, "早上好");
    source.say(GROUP, 1, 2, "wxid_lin:\n今天读什么？");
    let live = start(&source, vec![]);
    live.until("first sweep", |live| live.status()["state"] == "waiting");

    let friends = live.ask("list_contacts", json!({"kind":"friend"}));
    assert_eq!(names(&friends), ["安安", "林老师", "我"]);
    assert_eq!(
        friends["counts"],
        json!({"friend":3,"group":1,"official":1,"other":1})
    );
    assert_eq!(friends["items"][1]["nickname"], "小林");
    assert_eq!(friends["items"][1]["alias"], "lin88");
    let group = live.ask("get_group", json!({"conversationId":conversation(GROUP)}));
    assert_eq!(group["group"]["name"], "读书会");
    assert_eq!(group["group"]["memberCount"], 3);
    assert_eq!(group["group"]["ownerName"], "林老师");
    assert_eq!(group["group"]["announcement"], "周五见");
    assert_eq!(group["members"][0]["owner"], true);
    assert_eq!(group["members"][2]["name"], "远远");
    assert_eq!(group["members"][2]["friend"], false);

    let before = live.ask("get_change_marker", json!({}));
    source.say(GROUP, 2, 4, "我在路上");
    source.say(GROUP, 3, 1, "等你");
    live.until("live group messages", |live| {
        live.ask(
            "get_messages",
            json!({"conversationId":conversation(GROUP),"order":"desc"}),
        )["items"]
            .as_array()
            .unwrap()
            .len()
            == 3
    });
    let messages = live.ask(
        "get_messages",
        json!({"conversationId":conversation(GROUP),"order":"desc"}),
    );
    assert_eq!(messages["items"][0]["content"], "等你");
    assert_eq!(messages["items"][0]["fromSelf"], true);
    assert_eq!(messages["items"][1]["senderName"], "远远");
    assert_eq!(messages["items"][1]["fromSelf"], false);
    assert_eq!(messages["items"][2]["content"], "今天读什么？");
    let after = live.ask("get_change_marker", json!({}));
    assert_ne!(before["messages"], after["messages"]);
    assert_eq!(before["contacts"], after["contacts"]);

    source.contacts.execute_batch("INSERT INTO contact(username,local_type,remark,nick_name,quan_pin) VALUES('wxid_new',1,'','新朋友','xinpengyou'); DELETE FROM contact WHERE username='wxid_an'").unwrap();
    source
        .contacts
        .execute(
            "UPDATE chat_room SET ext_buffer=?1",
            [members(&[("wxid_lin", ""), ("wxid_new", "新人")])],
        )
        .unwrap();
    live.until("changed friends and members", |live| {
        names(&live.ask("list_contacts", json!({"kind":"friend"}))) == ["林老师", "我", "新朋友"]
            && live.ask("get_group", json!({"conversationId":conversation(GROUP)}))["members"][1]
                ["name"]
                == "新人"
    });
    assert_ne!(
        live.ask("get_change_marker", json!({}))["contacts"],
        after["contacts"]
    );
}

#[test]
fn a_database_without_saved_access_is_reported_and_does_not_stop_the_others() {
    let source = source();
    source.say("wxid_lin", 1, 2, "还在");
    let locked = database(&source.root.join("message/message_1.db"), 9);
    locked.execute_batch("CREATE TABLE other(id)").unwrap();
    let live = start(&source, vec![]);
    live.until("first sweep", |live| live.status()["state"] == "waiting");
    assert_eq!(live.status()["locked_databases"], 1);
    source.say("wxid_lin", 2, 2, "新的");
    live.until("a message beside the locked database", |live| {
        live.ask("get_messages", json!({}))["items"]
            .as_array()
            .unwrap()
            .len()
            == 2
    });
    live.until("settled", |live| live.status()["state"] == "waiting");
    assert_eq!(live.status()["locked_databases"], 1);
}

#[test]
fn a_source_without_any_saved_access_is_blocked_instead_of_empty() {
    let source = source();
    drop(source.chat);
    std::fs::remove_file(source.root.join("message/message_0.db")).unwrap();
    database(&source.root.join("message/message_1.db"), 9)
        .execute_batch("CREATE TABLE other(id)")
        .unwrap();
    let source = Source {
        chat: rusqlite::Connection::open_in_memory().unwrap(),
        ..source
    };
    let live = start(&source, vec![]);
    live.until("blocked", |live| live.status()["state"] == "blocked");
    assert_eq!(live.status()["error"], "source_credential_required");
}

#[test]
fn grants_limit_contacts_groups_and_conversations() {
    let source = source();
    source.say("wxid_lin", 1, 2, "privat");
    source.say(GROUP, 1, 4, "offen");
    let live = start(&source, vec![conversation(GROUP)]);
    live.until("first sweep", |live| live.status()["state"] == "waiting");
    let contacts = live.ask("list_contacts", json!({}));
    assert_eq!(names(&contacts), ["读书会"]);
    assert_eq!(contacts["counts"]["friend"], 0);
    let group = live.ask("get_group", json!({"conversationId":conversation(GROUP)}));
    assert_eq!(group["members"].as_array().unwrap().len(), 3);
    assert_eq!(
        live.ask(
            "get_group",
            json!({"conversationId":conversation("wxid_lin")})
        ),
        "scope_denied"
    );
    let recent = live.ask("recent_conversations", json!({}));
    assert_eq!(recent["items"].as_array().unwrap().len(), 1);
    assert_eq!(recent["items"][0]["conversationName"], "读书会");
}

#[test]
fn lists_page_search_and_refuse_cursors_of_another_list() {
    let source = source();
    source.say("wxid_lin", 1, 2, "alt");
    source.say(GROUP, 5, 4, "neu");
    let live = start(&source, vec![]);
    live.until("first sweep", |live| live.status()["state"] == "waiting");
    let mut seen = Vec::new();
    let mut cursor = Value::Null;
    loop {
        let page = live.ask("list_contacts", json!({"limit":2,"cursor":cursor}));
        seen.extend(names(&page).into_iter().map(str::to_owned));
        cursor = page["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
        assert_eq!(
            live.ask(
                "list_contacts",
                json!({"limit":2,"cursor":cursor,"kind":"friend"})
            ),
            "scope_denied"
        );
    }
    assert_eq!(seen, ["安安", "林老师", "我", "读书会", "日报", "远方"]);
    for search in ["LIN88", "linlao", "小林"] {
        assert_eq!(
            names(&live.ask("list_contacts", json!({"search":search}))),
            ["林老师"]
        );
    }
    let first = live.ask("recent_conversations", json!({"limit":1}));
    assert_eq!(first["items"][0]["lastMessage"]["content"], "neu");
    assert_eq!(first["items"][0]["memberCount"], 3);
    let second = live.ask(
        "recent_conversations",
        json!({"limit":1,"cursor":first["nextCursor"]}),
    );
    assert_eq!(second["items"][0]["conversationName"], "林老师");
    assert!(second["nextCursor"].is_null());
    let groups = live.ask("recent_conversations", json!({"kind":"group"}));
    assert_eq!(groups["items"].as_array().unwrap().len(), 1);
    let found = live.ask("recent_conversations", json!({"search":"林"}));
    assert_eq!(found["items"].as_array().unwrap().len(), 1);
    let members = live.ask(
        "get_group",
        json!({"conversationId":conversation(GROUP),"limit":2}),
    );
    let rest = live.ask(
        "get_group",
        json!({"conversationId":conversation(GROUP),"limit":2,"cursor":members["nextCursor"]}),
    );
    assert_eq!(rest["members"][0]["contactId"], "wxid_far");
    assert!(rest["nextCursor"].is_null());
    assert!(live.ask(
        "get_group",
        json!({"conversationId":conversation("wxid_lin")})
    )["group"]
        .is_null());
}
