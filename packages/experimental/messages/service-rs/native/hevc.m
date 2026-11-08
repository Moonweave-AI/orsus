// In-memory static HEVC decoding through macOS; no subprocess or temporary media files.
#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>
#import <CoreImage/CoreImage.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdlib.h>
#include <string.h>

static void receive(void *context, void *frame, OSStatus status, VTDecodeInfoFlags flags,
                    CVImageBufferRef image, CMTime pts, CMTime duration) {
    (void)frame; (void)flags; (void)pts; (void)duration;
    if (status == noErr && image && !*(CVImageBufferRef *)context)
        *(CVImageBufferRef *)context = CVBufferRetain(image);
}

// All input buffers are borrowed for this synchronous call. Caller owns the returned malloc buffer.
int cantilune_hevc_png(const uint8_t *vps, size_t vl, const uint8_t *sps, size_t sl,
                      const uint8_t *pps, size_t pl, const uint8_t *data, size_t length,
                      size_t maxPixels, size_t maxBytes, uint8_t **output, size_t *outputLength) {
    *output = NULL; *outputLength = 0;
    @autoreleasepool {
        CMVideoFormatDescriptionRef format = NULL;
        CMBlockBufferRef block = NULL;
        CMSampleBufferRef sample = NULL;
        VTDecompressionSessionRef session = NULL;
        CVImageBufferRef image = NULL;
        const uint8_t *sets[] = {vps, sps, pps};
        size_t sizes[] = {vl, sl, pl};
        OSStatus result = CMVideoFormatDescriptionCreateFromHEVCParameterSets(kCFAllocatorDefault, 3, sets, sizes, 4, NULL, &format);
        if (result != noErr) return 1;
        CMVideoDimensions dimensions = CMVideoFormatDescriptionGetDimensions(format);
        if (dimensions.width <= 0 || dimensions.height <= 0 ||
            (uint64_t)dimensions.width * (uint64_t)dimensions.height > maxPixels) { CFRelease(format); return 2; }
        result = CMBlockBufferCreateWithMemoryBlock(kCFAllocatorDefault, NULL, length, kCFAllocatorDefault, NULL, 0, length, 0, &block);
        if (result == noErr) result = CMBlockBufferReplaceDataBytes(data, block, 0, length);
        CMSampleTimingInfo timing = {CMTimeMake(1, 1), kCMTimeZero, kCMTimeInvalid};
        if (result == noErr) result = CMSampleBufferCreateReady(kCFAllocatorDefault, block, format, 1, 1, &timing, 1, &length, &sample);
        VTDecompressionOutputCallbackRecord callback = {receive, &image};
        NSDictionary *attributes = @{(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)};
        if (result == noErr) result = VTDecompressionSessionCreate(kCFAllocatorDefault, format, NULL, (__bridge CFDictionaryRef)attributes, &callback, &session);
        if (result == noErr) result = VTDecompressionSessionDecodeFrame(session, sample, 0, NULL, NULL);
        if (result == noErr && image) {
            CIImage *ci = [CIImage imageWithCVPixelBuffer:image];
            CIContext *context = [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @YES}];
            CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
            NSData *png = [context PNGRepresentationOfImage:ci format:kCIFormatRGBA8 colorSpace:space options:@{}];
            CGColorSpaceRelease(space);
            if (png.length > 0 && png.length <= maxBytes) {
                *output = malloc(png.length);
                if (*output) { memcpy(*output, png.bytes, png.length); *outputLength = png.length; }
            }
        }
        if (session) { VTDecompressionSessionInvalidate(session); CFRelease(session); }
        if (image) CVBufferRelease(image);
        if (sample) CFRelease(sample);
        if (block) CFRelease(block);
        CFRelease(format);
        return *output ? 0 : 3;
    }
}
void cantilune_media_free(void *buffer) { free(buffer); }
