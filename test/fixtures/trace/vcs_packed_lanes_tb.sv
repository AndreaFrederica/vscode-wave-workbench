// SPDX-License-Identifier: MPL-2.0
package lane_types;
  typedef enum logic [1:0] { OFF, LOCAL, SHARED } mode_t;
  typedef mode_t [0:2] modes_t;
  typedef enum logic [1:0] { FIRST, SECOND, THIRD } format_t;
  typedef logic [0:2] enabled_t;
  typedef struct packed {
    logic [3:0] result;
    logic tag;
  } output_t;

  function automatic format_t first_shared(modes_t modes, enabled_t enabled);
    for (int unsigned i = 0; i < 3; i++)
      if (enabled[i] && modes[i] == SHARED)
        return format_t'(i);
    return FIRST;
  endfunction
endpackage

module lane_copy(
  input logic [1:0][3:0] words_i,
  output logic [3:0] data_o,
  output logic tag_o
);
  assign data_o = words_i[1];
  assign tag_o = words_i[0][0];
endmodule

module packed_lanes_tb;
  import lane_types::*;
  localparam modes_t MODES = {LOCAL, SHARED, SHARED};
  localparam enabled_t ENABLED = 3'b101;
  localparam FMT = lane_types::first_shared(MODES, ENABLED);
  logic [2:0][3:0] data;
  output_t [0:2] outputs;
  output_t [2:0] selected;
  for (genvar lane = 0; lane < 3; lane++) begin : lanes
    localparam int COUNT = 2;
    logic [2:0][3:0] local_words;
    assign local_words = {4'h0, data[lane], data[lane]};
    lane_copy u_copy(
      .words_i(local_words[COUNT-1:0]),
      .data_o(outputs[lane].result),
      .tag_o(outputs[lane].tag)
    );
  end
  lane_copy u_selected(
    .words_i(data[1:0]),
    .data_o(selected[FMT].result),
    .tag_o(selected[FMT].tag)
  );
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, packed_lanes_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, packed_lanes_tb);
    end
    data = '0;
    #1 data[0] = 4'b0101;
    #1 data[1] = 4'b1010;
    #1 data[2] = 4'b1100;
    #1 data[1] = 4'bx10z;
    #1 $finish;
  end
endmodule
