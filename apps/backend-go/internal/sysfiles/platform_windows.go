//go:build windows

package sysfiles

import (
	"errors"
	"io/fs"
	"os"
	"strings"

	"golang.org/x/sys/windows"
)

// errSymlinkLeaf is what openNoFollow returns when the leaf is a symlink or other reparse point.
var errSymlinkLeaf = errors.New("leaf is a symlink")

// openNoFollow opens p read-only without following a reparse point (symlink or junction) at the
// leaf. FILE_FLAG_OPEN_REPARSE_POINT opens the link itself, which is then rejected; this is the
// Windows equivalent of O_NOFOLLOW + ELOOP.
func openNoFollow(p string) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(p)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: p, Err: err}
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: p, Err: err}
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		windows.CloseHandle(h)
		return nil, &fs.PathError{Op: "open", Path: p, Err: err}
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		windows.CloseHandle(h)
		return nil, errSymlinkLeaf
	}
	return os.NewFile(uintptr(h), p), nil
}

// openedPath reports the final path of an open handle (the /proc/self/fd equivalent).
func openedPath(fh *os.File) (string, error) {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(fh.Fd()), &buf[0], uint32(len(buf)), 0)
	if err != nil {
		return "", err
	}
	if int(n) > len(buf) {
		return "", errors.New("final path too long")
	}
	p := windows.UTF16ToString(buf[:n])
	// Strip the \\?\ (or \\?\UNC\) prefix so the path compares with filepath-cleaned roots.
	if rest, ok := strings.CutPrefix(p, `\\?\UNC\`); ok {
		return `\\` + rest, nil
	}
	return strings.TrimPrefix(p, `\\?\`), nil
}

func isDirNotEmpty(err error) bool {
	return errors.Is(err, windows.ERROR_DIR_NOT_EMPTY) || errors.Is(err, fs.ErrExist)
}

type diskStat struct{ total, used, free uint64 }

func diskUsage(path string) (diskStat, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return diskStat{}, err
	}
	var avail, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &avail, &total, &totalFree); err != nil {
		return diskStat{}, &fs.PathError{Op: "statfs", Path: path, Err: err}
	}
	return diskStat{total: total, used: total - totalFree, free: avail}, nil
}
