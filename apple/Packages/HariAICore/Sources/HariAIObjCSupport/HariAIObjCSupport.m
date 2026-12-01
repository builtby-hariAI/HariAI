#ifdef __APPLE__
#import "HariAIObjCSupport.h"

NSString *HariAICatchException(NS_NOESCAPE void (^block)(void)) {
    @try {
        block();
        return nil;
    } @catch (NSException *exception) {
        return exception.reason ?: exception.name;
    }
}
#endif
