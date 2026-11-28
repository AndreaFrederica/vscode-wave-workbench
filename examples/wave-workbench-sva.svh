// SPDX-License-Identifier: MPL-2.0

`ifndef WAVE_WORKBENCH_SVA_SVH
`define WAVE_WORKBENCH_SVA_SVH

// END_TICK and START_TICK are integer ticks in the caller's declared scale.
// Use fully qualified assertion and signal names in the two string arguments.
// Invoke from the failure action of the assertion being recorded.
`define WW_SVA_SAMPLE(ASSERTION_PATH, SIGNAL_PATH, SIGNAL, END_TICK, SCALE_FS) \
  $display("WW_SVA_SAMPLE {\"path\":\"%s\",\"signal\":\"%s\",\"bits\":\"%b\",\"end\":\"%0d\",\"scaleFs\":\"%0d\"}", \
    ASSERTION_PATH, SIGNAL_PATH, $sampled(SIGNAL), END_TICK, SCALE_FS)

`define WW_SVA_SAMPLE_STARTED(ASSERTION_PATH, SIGNAL_PATH, SIGNAL, START_TICK, END_TICK, SCALE_FS) \
  $display("WW_SVA_SAMPLE {\"path\":\"%s\",\"signal\":\"%s\",\"bits\":\"%b\",\"start\":\"%0d\",\"end\":\"%0d\",\"scaleFs\":\"%0d\"}", \
    ASSERTION_PATH, SIGNAL_PATH, $sampled(SIGNAL), START_TICK, END_TICK, SCALE_FS)

// VALUE must be evaluated in the same sampling context as EXPRESSION_TEXT.
// SIGNED is 1 for a signed result and 0 for an unsigned result.
`define WW_SVA_SAMPLED_EXPRESSION(ASSERTION_PATH, EXPRESSION_TEXT, VALUE, SIGNED, END_TICK, SCALE_FS) \
  $display("WW_SVA_SAMPLE {\"path\":\"%s\",\"expression\":\"%s\",\"bits\":\"%b\",\"signed\":%0d,\"end\":\"%0d\",\"scaleFs\":\"%0d\"}", \
    ASSERTION_PATH, EXPRESSION_TEXT, VALUE, SIGNED, END_TICK, SCALE_FS)

`define WW_SVA_SAMPLED_EXPRESSION_STARTED(ASSERTION_PATH, EXPRESSION_TEXT, VALUE, SIGNED, START_TICK, END_TICK, SCALE_FS) \
  $display("WW_SVA_SAMPLE {\"path\":\"%s\",\"expression\":\"%s\",\"bits\":\"%b\",\"signed\":%0d,\"start\":\"%0d\",\"end\":\"%0d\",\"scaleFs\":\"%0d\"}", \
    ASSERTION_PATH, EXPRESSION_TEXT, VALUE, SIGNED, START_TICK, END_TICK, SCALE_FS)

// Use as a sequence match item. Capture START_TICK in an assertion-local
// variable and pass it to each named sequence on the same attempt.
`define WW_SVA_STAGE(ASSERTION_PATH, SEQUENCE, STAGE, START_TICK, TICK, SCALE_FS) \
  $display("WW_SVA_STAGE {\"path\":\"%s\",\"sequence\":\"%s\",\"stage\":\"%s\",\"start\":\"%0d\",\"tick\":\"%0d\",\"scaleFs\":\"%0d\"}", \
    ASSERTION_PATH, SEQUENCE, STAGE, START_TICK, TICK, SCALE_FS)

`endif
