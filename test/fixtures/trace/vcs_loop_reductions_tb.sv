// SPDX-License-Identifier: MPL-2.0
module loop_reductions_tb #(parameter int Count = 3);
  typedef struct packed {
    logic [1:0] high;
    logic flag;
    logic [1:0] low;
  } status_t;
  logic [Count-1:0][4:0] lanes;
  logic [Count-1:0] mask;
  logic [4:0] or_out, and_out, xor_out;

  always_comb begin : merge_flags
    automatic status_t flags;
    flags = '0;
    for (int i = 0; i < int'(Count); i++)
      flags |= lanes[i] & {5{mask[i]}};
    or_out = flags;
  end
  always_comb begin : intersect_flags
    automatic status_t flags;
    flags = '1;
    for (int i = 0; i < Count; i++)
      flags &= lanes[i];
    and_out = flags;
  end
  always_comb begin : parity
    automatic status_t flags;
    flags = '0;
    for (int i = 1; i < Count; i++)
      flags ^= lanes[i];
    xor_out = flags;
  end
  logic [4:0] guarded_out;
  always_comb begin : select_lane
    automatic status_t flags;
    flags = lanes[0];
    if (mask[1] && !mask[2])
      flags = lanes[1];
    guarded_out = flags;
  end

  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, loop_reductions_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, loop_reductions_tb);
    end
    lanes = '0;
    mask = 3'b001;
    #1 lanes[1][2] = 1;
    #1 mask = 3'b011;
    #1 lanes[0][2] = 1;
    #1 lanes[2][2] = 1;
    #1 lanes[1][2] = 1'bx;
    #1 mask = 3'b010;
    #1 lanes[1][2] = 0;
    #1 lanes[2][2] = 1'bz;
    #1 mask = 3'b100;
    #1 $finish;
  end
endmodule
