/** Read-only subset of the protobuf messages shipped in Lizhi 5.21.12. Unknown provider fields remain skippable. */
import protobuf from 'protobufjs'
import { FeedAccountError } from './account-errors.ts'

const root = protobuf.parse(`syntax = "proto2";
message Head {
 optional int32 clientVersion=1; optional string deviceID=2; optional string deviceType=3;
 optional string sessionKey=4; optional int64 uid=5; optional string channelID=6; optional string token=7;
 optional int32 appID=8; optional int32 stage=9; optional int64 uniqueId=10; optional int32 subAppID=11;
 optional string lang=12; optional string traceID=13;
}
message PhoneRequest { optional Head head=1; optional string phoneNumber=2; optional int32 type=3; optional int32 versionId=4; }
message PhoneResponse { optional int32 rcode=1; optional bytes prompt=3; }
message LoginRequest {
 optional Head head=1; optional string mail=2; optional string password=3; optional int32 platform=4;
 optional string channel=5; optional int32 network=7; optional int64 rFlag=9; optional string smId=10; optional int32 versionId=11;
}
message LoginResponse { optional int32 rcode=1; optional int64 userId=2; optional string sessionKey=3; optional bytes prompt=11; }
message SubscribeRequest { optional Head head=1; optional int32 freshType=2; optional string performanceId=3; }
message VoiceDetail { optional string text=1; optional string shareUrl=2; }
message Voice {
 optional int64 voiceId=1; optional string name=2; optional int32 duration=3; optional int32 createTime=4;
 optional int64 jockeyId=5; optional VoiceDetail detailProperty=10; optional int32 state=11; optional string jockeyName=15; optional int32 privacyState=16;
}
message UserVoice { optional Voice voice=2; }
message SubscribeResponse {
 optional bytes prompt=1; optional int32 rcode=2; repeated UserVoice voices=3;
 optional int32 isLastPage=5; optional string performanceId=6;
}
`).root

/** Encode one exact native protobuf message.
 * @param name - Message declared in the shipped protocol subset.
 * @param fields - Native request fields or a producer-derived fixture.
 * @returns Encoded protobuf bytes; invalid fields reject before transport.
 */
export function encodeLizhiNative(name: string, fields: Record<string, unknown>): Uint8Array {
  const type = root.lookupType(name)
  const message = type.fromObject(fields)
  const error = type.verify(message)
  if (error) throw new FeedAccountError('invalid-input')
  return type.encode(message).finish()
}

/** Decode untrusted provider bytes while retaining exact 64-bit identifiers and field presence.
 * @param name - Expected native response message.
 * @param bytes - Bounded provider response.
 * @returns Fields for the owning JSON validator; malformed protobuf rejects.
 */
export function decodeLizhiNative(name: string, bytes: Uint8Array): unknown {
  try {
    const type = root.lookupType(name)
    return type.toObject(type.decode(bytes), { longs: String, bytes: String, arrays: true })
  } catch (error) { void error; throw new FeedAccountError('protocol') }
}
