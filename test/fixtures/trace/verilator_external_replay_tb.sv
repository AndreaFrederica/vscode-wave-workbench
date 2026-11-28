// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_external_replay_tb (
  input bit clk,
  input int unsigned payload,
  output int unsigned result = 0
);
  import "DPI-C" function int unsigned fetch_response(input int unsigned payload);
  always @(posedge clk) result <= fetch_response(payload);
endmodule
