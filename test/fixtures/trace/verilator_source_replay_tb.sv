// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_source_replay_tb (
  input logic clk,
  output logic first_q = 0,
  output logic second_q = 0
);
`ifdef VERILATOR
  import "DPI-C" function void record_source_assignment(input int site, input bit value);
`endif
  always @(posedge clk) begin
    first_q = !first_q; second_q = first_q ^ second_q;
`ifdef VERILATOR
    record_source_assignment(1, first_q);
    record_source_assignment(2, second_q);
`endif
  end
endmodule
