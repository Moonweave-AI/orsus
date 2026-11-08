/** Generate only synthetic editorial record-source bytes with bundled NewsTransport; never open a News store. */
ObjC.import('Foundation');ObjC.bindFunction('dlopen',['void *',['char *','int']]);$.dlopen('/System/Library/PrivateFrameworks/NewsTransport.framework/NewsTransport',2);
const base=$.NSClassFromString('NTPBRecordBase').alloc.init;base.identifier='config-fixture';base.recordType=7;
const config=$.NSClassFromString('NTPBForYouConfigRecord').alloc.init;config.base=base;config.addTodayFeedTopStoriesArticleIDs('Aabcdefghijklmnopqrstuv');config.trendingArticleListID='list-fixture';
const lb=$.NSClassFromString('NTPBRecordBase').alloc.init;lb.identifier='list-fixture';lb.recordType=4;
const list=$.NSClassFromString('NTPBArticleListRecord').alloc.init;list.base=lb;list.addArticleIDs('A1111111111111111111111');list.addArticleIDs('Aabcdefghijklmnopqrstuv');
function encode(record,version){const store=$.NSClassFromString('NTPBKeyValueStore').alloc.init;store.version=7;store.clientVersion=version;const pair=$.NSClassFromString('NTPBKeyValuePair').alloc.init;pair.key=record.base.identifier;pair.valueType=5;pair.recordData=record.data;store.addKeyValuePairs(pair);return ObjC.unwrap(store.data.base64EncodedStringWithOptions(0));}
JSON.stringify({config:ObjC.deepUnwrap(config.dictionaryRepresentation),list:ObjC.deepUnwrap(list.dictionaryRepresentation),configData:encode(config,5),listData:encode(list,7)});
