// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_output_replay_tb (
  input logic clk,
  input int unsigned payload,
  output int unsigned writes = 0
);
  import "DPI-C" function void write_output(input int unsigned payload);

  always @(posedge clk) begin
    write_output(payload);
    writes <= writes + 1;
  end
endmodule
