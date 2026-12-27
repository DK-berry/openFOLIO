// st_blocks and du charge each clone for shared extents. Ask APFS directly.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/mount.h>
#include <unistd.h>

int main(int argc, char **argv) {
    struct statfs volume;
    if (argc != 3 || statfs(argv[1], &volume)) return 1;
    if (strcmp(volume.f_fstypename, "apfs")) {
        puts("Non-APFS volume, checking byte independence only.");
        return 0;
    }
    struct attrlist attrs = {
        .bitmapcount = ATTR_BIT_MAP_COUNT,
        .commonattr = ATTR_CMN_RETURNED_ATTRS,
        .forkattr = ATTR_CMNEXT_PRIVATESIZE | ATTR_CMNEXT_CLONEID,
    };
    struct __attribute__((packed, aligned(4))) {
        uint32_t bytes;
        attribute_set_t returned;
        uint64_t private_size;
        uint64_t clone_id;
    } info[2];
    for (int i = 0; i < 2; ++i) {
        if (getattrlist(argv[i + 1], &attrs, &info[i], sizeof(info[i]), FSOPT_ATTR_CMN_EXTENDED) ||
            info[i].returned.forkattr != attrs.forkattr) return 2;
    }
    if (!info[0].clone_id || info[0].clone_id != info[1].clone_id || info[1].private_size) return 3;
    puts("PASS APFS shared clone ID, 0 private attachment bytes.");
    return 0;
}
