// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_async_replay_tb (
  input logic clk,
  input int unsigned count, payload,
  output int unsigned accepted = 0, signature = 0
);
  always @(posedge clk) begin
    accepted <= accepted + count;
    if (count != 0) signature <= (signature * 33) ^ payload;
  end
endmodule
