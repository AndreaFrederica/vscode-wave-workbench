// SPDX-License-Identifier: MPL-2.0
module matrix_fields_tb #(parameter int Width = 3, parameter int Count = 4);
  typedef struct packed {
    logic sign;
    logic [0:2] magnitude;
  } sample_t;
  typedef struct packed {
    logic sign;
    logic [Width-1:0] bits;
  } adjusted_t;
  logic [15:0] raw;
  logic [1:0] row;
  logic [2:0] column;
  logic negative;
  sample_t [2:3][5:4] lanes;
  sample_t picked, selected, result;
  adjusted_t adjusted;
  logic [0:2] magnitude;
  logic [Count-1:0][3:0] words;
  logic [Count-1:0] flags;
  logic [Count-1:0][1:0] low;

  assign lanes = raw;
  assign picked = lanes[2][4];
  assign selected = lanes[row][column];
  assign magnitude = picked.magnitude;
  always_comb begin
    result.sign = negative;
    result.magnitude = magnitude;
    adjusted.sign = negative;
    adjusted.bits = magnitude;
  end
  assign words = raw;
  always_comb begin
    for (int k = 0; k < Count; k++) begin
      flags[k] = words[k][2];
      low[k] = words[k][1:0];
    end
  end

  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, matrix_fields_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, matrix_fields_tb);
    end
    raw = '0;
    row = 2;
    column = 4;
    negative = 0;
    #1 raw[15:12] = '1;
    #2 raw[11:8] = 4'b1x10;
    negative = 1;
    #1 raw[7:4] = 4'b0z01;
    row = 3;
    column = 5;
    #1 raw[3:0] = '1;
    raw[7:4] = 4'b0x01;
    #1 $finish;
  end
endmodule
