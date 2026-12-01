#ifdef __APPLE__
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// Runs `block` and returns nil, or returns the reason if it raised an Objective-C exception.
/// Swift cannot catch these itself: AVAudioEngine raises them for a bad or vanished microphone.
NSString * _Nullable HariAICatchException(NS_NOESCAPE void (^block)(void));
NS_ASSUME_NONNULL_END
#endif
