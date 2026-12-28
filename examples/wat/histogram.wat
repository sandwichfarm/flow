;; FLOW 1.0 without an SDK. This small guest supports the single negotiated
;; offer and control in ../histogram/vectors.json and arbitrary valid blocks.
(module
  (@custom "flow.descriptor"
    "{\"abi\":65536,\"profile\":\"flow.histogram/1\",\"name\":\"Histogram\",\"role\":\"analysis\"}")
  (memory (export "memory") 5 5)
  (global $in i32 (i32.const 4096))
  (global $out i32 (i32.const 147456))
  ;; 0 new, 1 active, 2 closed
  (global $phase (mut i32) (i32.const 0))

  ;; Open (63 bytes), Ready (124 bytes) and a padded Signal (16 bytes).
  (data (i32.const 64)
    "\a5drate\01eminor\00gprofilepflow.histogram/1hcapacity\02hmaxBytes\1a\00\01\00\00")
  (data (i32.const 128)
    "\a5eminor\00gprofilepflow.histogram/1hcapacity\02hmaxBytes\1a\00\01\00\00"
    "kdescription\a3dnameiHistogramdrolehanalysisgprofilepflow.histogram/1")
  (data (i32.const 256) "\05\00\00\00dping\00\00\00\00\00\00\00")

  (func (export "flow_version") (result i32) (i32.const 65536))
  ;; 131,096 bytes per region. Low 32 bits hold the offset.
  (func (export "flow_region") (param $kind i32) (result i64)
    (if (i32.eqz (local.get $kind)) (then (return (i64.const 0x00020018_00001000))))
    (if (i32.eq (local.get $kind) (i32.const 1))
      (then (return (i64.const 0x00020018_00024000))))
    (i64.const 0))

  ;; Compare a fixed message with the host mailbox.
  (func $matches (param $expected i32) (param $n i32) (result i32)
    (loop $next
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (if (i32.ne (i32.load8_u (i32.add (global.get $in) (local.get $n)))
                  (i32.load8_u (i32.add (local.get $expected) (local.get $n))))
        (then (return (i32.const 0))))
      (br_if $next (local.get $n)))
    (i32.const 1))

  (func $open (param $n i32) (result i32)
    (if (i32.ne (local.get $n) (i32.const 63)) (then (return (i32.const -1))))
    (if (i32.eqz (call $matches (i32.const 64) (local.get $n))) (then (return (i32.const -1))))
    (memory.copy (global.get $out) (i32.const 128) (i32.const 124))
    (global.set $phase (i32.const 1))
    (i32.const 124))

  (func $signal (param $n i32) (result i32)
    (if (i32.ne (local.get $n) (i32.const 16)) (then (return (i32.const -1))))
    (if (i32.eqz (call $matches (i32.const 256) (i32.const 9))) (then (return (i32.const -1))))
    ;; The supported ping occupies nine bytes. All seven padding bytes must be zero.
    (if (i64.gt_u (i64.load offset=8 (global.get $in)) (i64.const 255))
      (then (return (i32.const -2))))
    (memory.copy (global.get $out) (global.get $in) (local.get $n))
    (local.get $n))

  (func $work (param $n i32) (result i32)
    (local $count i32) (local $result i32) (local $bin i32)
    (if (i32.lt_u (local.get $n) (i32.const 24)) (then (return (i32.const -2))))
    (local.set $count (i32.load offset=8 (global.get $in)))
    (if (i32.eqz (local.get $count)) (then (return (i32.const -2))))
    (if (i64.gt_u (i64.load (global.get $in))
          (i64.sub (i64.const 9007199254740991) (i64.extend_i32_u (local.get $count))))
      (then (return (i32.const -2))))
    (if (i32.load offset=12 (global.get $in)) (then (return (i32.const -2))))
    (if (i32.ne (i32.load offset=16 (global.get $in)) (i32.sub (local.get $n) (i32.const 24)))
      (then (return (i32.const -2))))
    (if (i32.ne (local.get $count) (i32.load offset=16 (global.get $in)))
      (then (return (i32.const -2))))
    (local.set $result (i32.load offset=20 (global.get $in)))
    (if (i32.or (i32.gt_u (local.get $count) (i32.const 65536))
                (i32.gt_u (local.get $result) (i32.const 65536)))
      (then (return (i32.const -3))))
    (if (i32.ne (local.get $result) (i32.const 1024)) (then (return (i32.const -2))))

    (memory.fill (global.get $out) (i32.const 0) (local.get $result))
    (loop $pixel
      (local.set $count (i32.sub (local.get $count) (i32.const 1)))
      (local.set $bin (i32.add (global.get $out)
        (i32.shl (i32.load8_u offset=24 (i32.add (global.get $in) (local.get $count))) (i32.const 2))))
      (i32.store (local.get $bin) (i32.add (i32.load (local.get $bin)) (i32.const 1)))
      (br_if $pixel (local.get $count)))
    (local.get $result))

  (func $dispatch (param $op i32) (param $n i32) (result i32)
    (if (i32.gt_u (local.get $n) (i32.const 131096)) (then (return (i32.const -3))))
    (if (i32.eq (local.get $op) (i32.const 9)) (then
      (global.set $phase (i32.const 2))
      (if (local.get $n) (then (return (i32.const -2))))
      (return (i32.const 0))))
    (if (i32.and (i32.eqz (global.get $phase)) (i32.eq (local.get $op) (i32.const 1)))
      (then (return (call $open (local.get $n)))))
    (if (i32.ne (global.get $phase) (i32.const 1)) (then (return (i32.const -2))))
    (if (i32.eq (local.get $op) (i32.const 3)) (then (return (call $work (local.get $n)))))
    (if (i32.eq (local.get $op) (i32.const 5)) (then (return (call $signal (local.get $n)))))
    (i32.const -2))

  (func (export "flow_call") (param $op i32) (param $n i32) (result i32)
    (local $status i32)
    (local.set $status (call $dispatch (local.get $op) (local.get $n)))
    (if (i32.lt_s (local.get $status) (i32.const 0))
      (then (global.set $phase (i32.const 2))))
    (local.get $status)))
