// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_statement_pause_tb (
  input logic clk,
  output logic first_q = 0,
  output logic second_q = 0,
  output logic [3:0] indexed_q = 0,
  output logic [1:0][-1:0] matrix_q = 0
);
`ifdef VERILATOR
  import "DPI-C" function void enter_statement(input int site, input int line,
                                                inout bit first, inout bit second, inout bit [3:0] local_value,
                                                input bit signed [3:0] local_index, inout bit [3:0] indexed, inout bit [1:0][-1:0] matrix);
`endif
  task automatic update_cycle;
    bit [3:0] local_value = 4'b0000;
    bit signed [3:0] local_index = -1;
`ifdef VERILATOR
    enter_statement(1, `__LINE__ + 2, first_q, second_q, local_value, local_index, indexed_q, matrix_q);
`endif
    first_q = !first_q;
`ifdef VERILATOR
    enter_statement(2, `__LINE__ + 2, first_q, second_q, local_value, local_index, indexed_q, matrix_q);
`endif
    second_q = first_q ^ second_q ^ local_value[0] ^ indexed_q[local_index + 2] ^ matrix_q[1][local_index];
  endtask
  always @(posedge clk) update_cycle();
endmodule
