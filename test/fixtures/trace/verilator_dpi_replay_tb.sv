// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_dpi_replay_tb (
  input logic clk, enable,
  output int result = -2
);
  import "DPI-C" function int take_reply();
  import "DPI-C" function void request_byte();

  always @(posedge clk) begin
    result <= take_reply();
    if (enable) request_byte();
  end
endmodule
