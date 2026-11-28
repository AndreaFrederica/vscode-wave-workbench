// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_statement_pause_tb (
  input logic clk,
  output logic first_q = 0,
  output logic second_q = 0
);
`ifdef VERILATOR
  import "DPI-C" function void enter_statement(input int site, input int line, input bit first, input bit second);
`endif
  always @(posedge clk) begin
`ifdef VERILATOR
    enter_statement(1, `__LINE__ + 2, first_q, second_q);
`endif
    first_q = !first_q;
`ifdef VERILATOR
    enter_statement(2, `__LINE__ + 2, first_q, second_q);
`endif
    second_q = first_q ^ second_q;
  end
endmodule
