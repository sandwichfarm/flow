;; A standalone ABI fixture. The profile returns each work item's bytes unchanged.
(module
  (@custom "flow.descriptor" "{\"abi\":65536,\"profile\":\"test.copy/1\",\"name\":\"Copy\",\"role\":\"transform\"}")
  (memory (export "memory") 6 6)
  (data (i32.const 0) "\a4\65minor\00\67profile\6btest.copy/1\68capacity\01\68maxBytes\1a\00\01\00\00")

  (func (export "flow_version") (result i32)
    i32.const 65536)

  ;; Each region reserves a 24-byte header, 64 KiB of metadata and 64 KiB of data.
  (func (export "flow_region") (param $kind i32) (result i64)
    (select (i64.const 0x20018_00030018) (i64.const 0x20018_00010000) (local.get $kind)))

  (func (export "flow_call") (param $op i32) (param $len i32) (result i32)
    (local $size i32)
    (if (i32.eq (local.get $op) (i32.const 1))
      (then
        (memory.copy (i32.const 0x30018) (i32.const 0) (i32.const 52))
        (return (i32.const 52))))
    (if (i32.eq (local.get $op) (i32.const 3))
      (then
        (local.set $size (i32.load (i32.const 0x10010)))
        (memory.copy
          (i32.const 0x30018)
          (i32.sub (i32.add (i32.const 0x10000) (local.get $len)) (local.get $size))
          (local.get $size))
        (return (local.get $size))))
    (if (i32.eq (local.get $op) (i32.const 5))
      (then
        (memory.copy (i32.const 0x30018) (i32.const 0x10000) (local.get $len))
        (return (local.get $len))))
    (if (i32.eq (local.get $op) (i32.const 9)) (then (return (i32.const 0))))
    i32.const -2))
