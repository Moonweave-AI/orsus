/** Generate only synthetic subscription-store fixture bytes with the OS-bundled codecs; never open a News store. */
ObjC.import('Foundation');ObjC.bindFunction('dlopen',['void *',['char *','int']]);$.dlopen('/System/Library/PrivateFrameworks/NewsTransport.framework/NewsTransport',2);
function entry(type,id,order){const v=$.NSMutableDictionary.dictionary;v.setObjectForKey($.NSNumber.numberWithInt(type),'subscriptionType');v.setObjectForKey($.NSNumber.numberWithInt(order),'subscriptionOrder');v.setObjectForKey($.NSNumber.numberWithInt(1),'subscriptionOrigin');v.setObjectForKey($.NSNumber.numberWithInt(0),'zone');v.setObjectForKey($.NSDate.dateWithTimeIntervalSince1970(1700000000),'dateAdded');v.setObjectForKey(id,'tagID');return v;}
const channel='Tabcdefghijklmnopqrstuv';const other='T1111111111111111111111';const root=$.NSMutableDictionary.dictionary;
root.setObjectForKey(entry(0,channel,1),'tag-'+channel+'-subscription');root.setObjectForKey(entry(2,other,2),'mutedTag-'+other);
const sidecar=$.NSPropertyListSerialization.dataWithPropertyListFormatOptionsError(root,$.NSPropertyListBinaryFormat_v1_0,0,null);
const store=$.NSClassFromString('NTPBKeyValueStore').alloc.init;store.version=7;store.clientVersion=8;store.plistSidecar=sidecar;
const sync=$.NSClassFromString('NTPBPrivateDataControllerSyncState').alloc.init;const pair=$.NSClassFromString('NTPBKeyValuePair').alloc.init;
pair.key='sync-state';pair.valueType=13;pair.privateDataControllerSyncState=sync;store.addKeyValuePairs(pair);
JSON.stringify({version:Number(store.version),clientVersion:Number(store.clientVersion),data:ObjC.unwrap(store.data.base64EncodedStringWithOptions(0))});
