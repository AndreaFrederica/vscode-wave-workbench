// SPDX-License-Identifier: MPL-2.0
package lane_codes;
  typedef enum logic [4:7] { IDLE = 4'b0000, ACTIVE = 4'b1010, UNKNOWN = 4'bx10z } code_t;
endpackage

module copy_code(input lane_codes::code_t code_i, output lane_codes::code_t code_o);
  assign code_o = code_i;
endmodule

module copy_nibble(input logic [3:0] data_i, output logic [3:0] data_o);
  assign data_o = data_i;
endmodule

module generated_loops_tb;
  localparam int ROW = 0;
  localparam int LANES = 2;
  localparam int BITS = 4;
  localparam bit FLIP = 1;
  logic [0:1][1:0][3:0] payload;
  logic [1:0][3:0] result;
  logic [0:1][3:0] by_lane;
  logic [0:3] mirrored;
  logic [1:0][3:0] middle;
  wire [3:0] low_nibble = payload[ROW][0];
  always_comb begin
    for (int unsigned b = 0; b < LANES; b++) begin
      if (b == 1) begin
        by_lane[b] = payload[ROW][b];
      end else begin
        by_lane[b] = low_nibble;
      end
    end
    for (int unsigned b = 0; b < BITS; b++)
      mirrored[b] = FLIP ? payload[ROW][1][BITS-1-b] : payload[ROW][1][b];
    for (int unsigned b = 0; b < LANES; b++)
      middle[b][1 +: 2] = payload[ROW][b][1 +: 2];
  end
  lane_codes::code_t [0:1] codes_in;
  lane_codes::code_t [1:0] codes_out;
  for (genvar lane = 0; lane < 2; lane++) begin : lanes
    localparam int WIDTH = 4;
    logic [3:0] data, folded;
    // Same spelling as the loop-local counter. This signal is unrelated.
    logic [31:0] b;
    assign b = 32'd32 + lane;
    copy_nibble u_copy(.data_i(payload[ROW][lane]), .data_o(data));
    copy_code u_codes(.code_i(codes_in[lane]), .code_o(codes_out[lane]));
    always_comb for (int unsigned b = 0; b < WIDTH; b++)
      folded[b] = data[b];
    assign result[lane] = folded;
  end
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, generated_loops_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, generated_loops_tb);
    end
    payload = '0;
    codes_in = {lane_codes::IDLE, lane_codes::IDLE};
    #1 payload[1] = 8'hff;
    #1 payload[0][0] = 4'b1001;
    codes_in[0] = lane_codes::ACTIVE;
    #1 payload[0][1] = 4'bx10z;
    codes_in[1] = lane_codes::UNKNOWN;
    #1 $finish;
  end
endmodule
