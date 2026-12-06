//go:build unix

package sysfiles

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

// errSymlinkLeaf is what openNoFollow returns when the leaf is a symlink.
var errSymlinkLeaf = syscall.ELOOP

// openNoFollow opens p read-only with O_NOFOLLOW, so a symlink at the leaf fails with ELOOP.
func openNoFollow(p string) (*os.File, error) {
	return os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
}

// openedPath reports where an open handle really points, via /proc/self/fd. Where /proc is
// absent (macOS) it errors and the caller skips the re-check, as before.
func openedPath(fh *os.File) (string, error) {
	return os.Readlink("/proc/self/fd/" + fmt.Sprint(fh.Fd()))
}

func isDirNotEmpty(err error) bool {
	return errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST)
}

type diskStat struct{ total, used, free uint64 }

func diskUsage(path string) (diskStat, error) {
	var sf syscall.Statfs_t
	if err := syscall.Statfs(path, &sf); err != nil {
		return diskStat{}, err
	}
	bs := statBlockSize(&sf)
	return diskStat{
		total: uint64(sf.Blocks) * bs,
		used:  (uint64(sf.Blocks) - uint64(sf.Bfree)) * bs,
		free:  uint64(sf.Bavail) * bs,
	}, nil
}
