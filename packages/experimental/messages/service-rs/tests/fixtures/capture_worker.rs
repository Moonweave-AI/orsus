//! Feature-gated source fixture, never included in normal releases.
use orsus_message_store::{
    wechat::{ScanConfig, ScanFrame},
    write_frame, Message,
};
use std::io::Write;
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let config: ScanConfig = serde_json::from_str(&args[1]).unwrap();
    let behavior = std::fs::read_to_string(config.root.join("behavior")).unwrap_or_default();
    if behavior == "encrypted-wechat" {
        orsus_message_store::wechat::stream_fixture(
            args[1].as_bytes(),
            &mut std::io::stdout().lock(),
            |_identity, salt| match salt {
                "01010101010101010101010101010101" => Ok(zeroize::Zeroizing::new(vec![31; 32])),
                "02020202020202020202020202020202" => Ok(zeroize::Zeroizing::new(vec![32; 32])),
                _ => Err("source_credential_unavailable".into()),
            },
        )
        .unwrap();
        return;
    }
    if behavior == "hang" {
        loop {
            std::thread::park();
        }
    }
    if behavior == "malformed" {
        std::io::stdout().write_all(&[0, 0, 0, 1, b'{']).unwrap();
        return;
    }
    let messages: Vec<Message> =
        serde_json::from_slice(&std::fs::read(config.root.join("messages.json")).unwrap()).unwrap();
    let mut count = messages.len();
    if behavior == "media" {
        let frames = std::fs::read(config.root.join("media.json")).unwrap();
        let frame: ScanFrame = serde_json::from_slice(&frames).unwrap();
        write_frame(
            &mut std::io::stdout().lock(),
            &serde_json::to_vec(&frame).unwrap(),
            1048576,
        )
        .unwrap();
        count += 1;
    }
    for batch in messages.chunks(config.batch_rows) {
        let frame = ScanFrame::Batch {
            checkpoint: count.to_string(),
            messages: batch.to_vec(),
        };
        write_frame(
            &mut std::io::stdout().lock(),
            &serde_json::to_vec(&frame).unwrap(),
            1048576,
        )
        .unwrap();
    }
    if matches!(behavior.as_str(), "articles" | "articles-timeout") {
        write_frame(
            &mut std::io::stdout().lock(),
            &serde_json::to_vec(&ScanFrame::ChatComplete {
                databases: 1,
                observations: count,
            })
            .unwrap(),
            1048576,
        )
        .unwrap();
        if behavior == "articles-timeout" {
            loop {
                std::thread::park();
            }
        }
        let frames = std::fs::read(config.root.join("articles.json")).unwrap();
        let frame: ScanFrame = serde_json::from_slice(&frames).unwrap();
        write_frame(
            &mut std::io::stdout().lock(),
            &serde_json::to_vec(&frame).unwrap(),
            1048576,
        )
        .unwrap();
    }
    let articles = behavior == "articles";
    write_frame(
        &mut std::io::stdout().lock(),
        &serde_json::to_vec(&ScanFrame::Complete {
            databases: 1,
            article_databases: articles.then_some(1),
            article_failures: articles.then_some(0),
            article_observations: articles.then_some(1),
            observations: count,
            locked: 0,
        })
        .unwrap(),
        1048576,
    )
    .unwrap();
}
